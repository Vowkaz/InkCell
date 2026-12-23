import { execFile, spawn } from 'node:child_process'

const BIN = () => process.env.SHEETS_CLAUDE_BIN || 'claude'

/** The user's own login is used. API keys and settings of a surrounding Claude Code session are left out. */
export function claudeEnv(from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...from }
  for (const k of Object.keys(env)) {
    if (k === 'CLAUDE_CODE_OAUTH_TOKEN') continue
    if (/^(ANTHROPIC_|CLAUDE_CODE_)/.test(k) || k === 'CLAUDECODE') delete env[k]
  }
  return env
}

export type Login = 'ready' | 'signed-out' | 'missing'

export function loginStatus(): Promise<Login> {
  return new Promise(resolve => {
    execFile(BIN(), ['auth', 'status'], { env: claudeEnv(), timeout: 15_000 }, (err, stdout) => {
      if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') return resolve('missing')
      try { resolve(JSON.parse(stdout).loggedIn ? 'ready' : 'signed-out') } catch { resolve('signed-out') }
    })
  })
}

export interface RunOptions {
  prompt: string
  system: string
  model: string
  session: string | null
  mcpUrl: string
  cwd: string
  signal: AbortSignal
  onText: (delta: string) => void
}

export interface RunResult { session: string | null; error: string | null; sessionLost: boolean }

export function explain(raw: string, resetsAt?: number): string {
  if (/not logged in|\/login|authentication|oauth|401/i.test(raw)) return 'Claude Code is signed out. Run `claude` in a terminal, sign in with /login, then try again.'
  if (resetsAt || /limit (reached|hit)|hit your .*limit|usage limit|rate.?limit|429/i.test(raw)) {
    const when = resetsAt ? ` It resets at ${new Date(resetsAt * 1000).toLocaleString()}.` : ''
    return `Your Claude subscription limit has been reached.${when}`
  }
  return `Claude stopped with an error: ${raw.trim().slice(0, 500) || 'no details were given'}`
}

export function runClaude(o: RunOptions): Promise<RunResult> {
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--tools', '', '--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: { sheets: { type: 'http', url: o.mcpUrl } } }),
    '--allowedTools', 'mcp__sheets', '--setting-sources', '', '--disable-slash-commands', '--model', o.model, '--system-prompt', o.system]
  if (o.session) args.push('--resume', o.session)

  return new Promise(resolve => {
    let session = o.session
    let result: { is_error?: boolean; result?: string; errors?: string[] } | null = null
    let resetsAt: number | undefined
    let stderr = ''
    let rest = ''
    let wrote = false
    const p = spawn(BIN(), args, { env: claudeEnv(), cwd: o.cwd, stdio: ['pipe', 'pipe', 'pipe'] })

    const onLine = (line: string) => {
      let m
      try { m = JSON.parse(line) } catch { return }
      if (m.type === 'system' && m.subtype === 'init') session = m.session_id
      else if (m.type === 'stream_event') {
        const e = m.event
        if (e?.type === 'content_block_start' && e.content_block?.type === 'text' && wrote) o.onText('\n\n')
        if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta') { wrote = true; o.onText(e.delta.text) }
      } else if (m.type === 'rate_limit_event' && m.rate_limit_info?.status === 'rejected') resetsAt = m.rate_limit_info.resetsAt
      else if (m.type === 'result') result = m
    }
    p.stdout.setEncoding('utf8').on('data', (d: string) => {
      const lines = (rest + d).split('\n')
      rest = lines.pop()!
      lines.forEach(onLine)
    })
    p.stderr.setEncoding('utf8').on('data', (d: string) => { stderr = (stderr + d).slice(-4000) })
    p.stdin.on('error', () => { /* the process ended early; its exit is reported below */ })
    p.stdin.end(o.prompt)

    let killer: NodeJS.Timeout | undefined
    const stop = () => { p.kill('SIGTERM'); killer = setTimeout(() => p.kill('SIGKILL'), 3000) }
    if (o.signal.aborted) stop()
    else o.signal.addEventListener('abort', stop, { once: true })

    let done = false
    const finish = (error: string | null, sessionLost = false) => {
      if (done) return
      done = true
      clearTimeout(killer)
      o.signal.removeEventListener('abort', stop)
      resolve({ session, error, sessionLost })
    }
    p.on('error', (e: NodeJS.ErrnoException) => finish(e.code === 'ENOENT'
      ? 'Claude Code was not found. Install it from https://claude.com/claude-code and sign in, then try again.' : explain(e.message)))
    p.on('close', code => {
      if (rest) onLine(rest)
      if (result && !result.is_error) return finish(null)
      const raw = [result?.result, ...(result?.errors ?? []), stderr].filter(Boolean).join('\n') || `exit code ${code}`
      finish(explain(raw, resetsAt), /No conversation found/i.test(raw))
    })
  })
}
