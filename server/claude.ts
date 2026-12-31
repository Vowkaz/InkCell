import { execFile, spawn } from 'node:child_process'
import { join } from 'node:path'

export const claudeCommand = () => process.env.INKCELL_CLAUDE_BIN || 'claude'
export const NO_CLAUDE = 'Claude Code was not found. Install it from https://claude.com/claude-code and sign in, then try again.'

/** The user's own login is used. API keys and settings of a surrounding Claude Code session are left out.
 * With `home`, the login is the one kept in that folder, and nothing of the owner's is within reach. */
export function claudeEnv(from: NodeJS.ProcessEnv = process.env, home?: string): NodeJS.ProcessEnv {
  const env = { ...from }
  if (home) {
    for (const k of Object.keys(env)) if (/^(ANTHROPIC_|CLAUDE)/.test(k)) delete env[k]
    // The sign-in page is for the guest: in the browser of this computer, the owner's account could answer it.
    return { ...env, CLAUDE_CONFIG_DIR: home, ANTHROPIC_CONFIG_DIR: join(home, 'anthropic'), BROWSER: 'true' }
  }
  for (const k of Object.keys(env)) {
    if (k === 'CLAUDE_CODE_OAUTH_TOKEN') continue
    if (/^(ANTHROPIC_|CLAUDE_CODE_)/.test(k) || k === 'CLAUDECODE') delete env[k]
  }
  return env
}

export type Login = 'ready' | 'signed-out' | 'missing'

/** Whose Claude account is in use, and whether there is one. */
export function loginStatus(home?: string): Promise<{ status: Login; account?: { email: string; plan: string } }> {
  return new Promise(resolve => {
    execFile(claudeCommand(), ['auth', 'status'], { env: claudeEnv(process.env, home), timeout: 15_000 }, (err, stdout) => {
      if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') return resolve({ status: 'missing' })
      try {
        const { loggedIn, email, subscriptionType } = JSON.parse(stdout)
        resolve(loggedIn ? { status: 'ready', account: { email: String(email ?? ''), plan: String(subscriptionType ?? '') } } : { status: 'signed-out' })
      } catch { resolve({ status: 'signed-out' }) }
    })
  })
}

/** Signs out Claude Code itself, so also in the terminal, or only a guest. Whether it worked. */
export async function logOut(home?: string): Promise<boolean> {
  await new Promise<void>(resolve => { execFile(claudeCommand(), ['auth', 'logout'], { env: claudeEnv(process.env, home), timeout: 15_000 }, () => resolve()) })
  return (await loginStatus(home)).status === 'signed-out'
}

export interface RunOptions {
  prompt: string
  system: string
  model: string
  /** Continues an earlier call, so the second step still knows the first. */
  session?: string
  /** Lets this call search the web. Never use it for a call that sees the workbook. */
  web?: boolean
  /** A PDF to go with the prompt. This call leaves no record on disk, so it cannot be continued. */
  pdf?: Buffer
  /** Leaves no record on disk either. */
  once?: boolean
  cwd: string
  /** Whose account to use, if it is not the owner's. */
  home?: string
  signal: AbortSignal
}

export type RunResult = { text: string; session: string } | { error: string }

export function explain(raw: string, resetsAt?: number): string {
  if (/not logged in|\/login|authentication|oauth|401/i.test(raw)) return 'Claude Code is signed out. Sign in, then try again.'
  if (resetsAt || /limit (reached|hit)|hit your .*limit|usage limit|rate.?limit|429/i.test(raw)) {
    const when = resetsAt ? ` It resets at ${new Date(resetsAt * 1000).toLocaleString()}.` : ''
    return `Your Claude subscription limit has been reached.${when}`
  }
  return `Claude stopped with an error: ${raw.trim().slice(0, 500) || 'no details were given'}`
}

/** One question to Claude, with no tools at all unless `web` is set: it can only answer with text. */
export function runClaude(o: RunOptions): Promise<RunResult> {
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--tools', o.web ? 'WebSearch' : '', '--strict-mcp-config', '--setting-sources', '',
    '--disable-slash-commands', '--model', o.model, '--system-prompt', o.system]
  if (o.web) args.push('--allowedTools', 'WebSearch')
  if (o.pdf) args.push('--input-format', 'stream-json')
  if (o.pdf || o.once) args.push('--no-session-persistence')
  if (o.session) args.push('--resume', o.session)

  return new Promise(resolve => {
    let session = o.session ?? ''
    let result: { is_error?: boolean; result?: string; errors?: string[] } | null = null
    let resetsAt: number | undefined
    let stderr = ''
    let rest = ''
    const p = spawn(claudeCommand(), args, { env: claudeEnv(process.env, o.home), cwd: o.cwd, stdio: ['pipe', 'pipe', 'pipe'] })

    const onLine = (line: string) => {
      let m
      try { m = JSON.parse(line) } catch { return }
      if (m.type === 'system' && m.subtype === 'init') session = m.session_id
      else if (m.type === 'rate_limit_event' && m.rate_limit_info?.status === 'rejected') resetsAt = m.rate_limit_info.resetsAt
      else if (m.type === 'result') result = m
    }
    p.stdout.setEncoding('utf8').on('data', (d: string) => {
      const lines = (rest + d).split('\n')
      rest = lines.pop()!
      lines.forEach(onLine)
    })
    p.stderr.setEncoding('utf8').on('data', (d: string) => { stderr = (stderr + d).slice(-4000) })
    p.stdin.on('error', () => { /* the process ended early; its exit is reported below */ })
    p.stdin.end(!o.pdf ? o.prompt : `${JSON.stringify({ type: 'user', message: { role: 'user', content: [
      { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: o.pdf.toString('base64') } }, { type: 'text', text: o.prompt }] } })}\n`)

    let killer: NodeJS.Timeout | undefined
    const stop = () => { p.kill('SIGTERM'); killer = setTimeout(() => p.kill('SIGKILL'), 3000) }
    if (o.signal.aborted) stop()
    else o.signal.addEventListener('abort', stop, { once: true })
    const finish = (r: RunResult) => { clearTimeout(killer); o.signal.removeEventListener('abort', stop); resolve(r) }

    p.on('error', (e: NodeJS.ErrnoException) => finish({ error: e.code === 'ENOENT' ? NO_CLAUDE : explain(e.message) }))
    p.on('close', code => {
      if (rest) onLine(rest)
      if (result && !result.is_error) return finish({ text: result.result ?? '', session })
      finish({ error: explain([result?.result, ...(result?.errors ?? []), stderr].filter(Boolean).join('\n') || `exit code ${code}`, resetsAt) })
    })
  })
}
