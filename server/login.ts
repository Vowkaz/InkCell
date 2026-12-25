import { type ChildProcess, spawn } from 'node:child_process'
import { UserError } from './books.ts'
import { claudeCommand, claudeEnv, NO_CLAUDE } from './claude.ts'

const LINK_WAIT = 20_000
const CODE_WAIT = 60_000
const GIVE_UP = 15 * 60_000
const HOSTS = /^([a-z0-9-]+\.)*(claude\.(ai|com)|anthropic\.com)$/

/** The sign-in page in what `claude auth login` printed, once the whole link has arrived. */
export function signInLink(printed: string): string | null {
  // The link comes inside a terminal hyperlink, so a control character may end it.
  const url = /https:\/\/[^\s\x00-\x1f\x7f]+(?=[\s\x00-\x1f\x7f])/.exec(printed)?.[0]
  return url && URL.canParse(url) && HOSTS.test(new URL(url).hostname) ? url : null
}

interface Attempt {
  process: ChildProcess
  console: boolean
  link: Promise<string>
  url?: string
  /** Told to stop, but not closed yet. */
  ending?: boolean
  cancelled?: boolean
  /** Whether Claude Code signed in, known when it closes. */
  closed: Promise<boolean>
}

/**
 * Signs in with `claude auth login`. Claude Code opens the browser, makes the link and keeps the credential:
 * this app only shows the link and hands over the code, and never sees a token.
 */
export class SignIn {
  private attempt: Attempt | null = null
  private ended: 'none' | 'done' | 'failed' = 'none'
  /** `home` is for a guest, whose account is kept apart. */
  constructor(private cwd: string, private home?: string) {}

  state(): { signIn: 'none' | 'waiting' | 'done' | 'failed'; url?: string } {
    return this.attempt ? { signIn: 'waiting', url: this.attempt.url } : { signIn: this.ended }
  }

  /** The link to sign in. Only the process that made it can use its code, so a second call gets the same one.
   * With `console`, for an account that pays by use instead of a subscription. */
  async start(console = false): Promise<string> {
    if (this.attempt && this.attempt.console !== console) await this.cancel()
    while (this.attempt?.ending) await this.attempt.closed
    return (this.attempt ??= this.open(console)).link
  }

  async code(code: string): Promise<void> {
    const a = this.attempt
    if (!a) throw new UserError('This sign-in is over. Start again.', 409)
    a.process.stdin!.write(`${code}\n`)
    const slow = setTimeout(() => this.kill(a), CODE_WAIT)
    const ok = await a.closed
    clearTimeout(slow)
    if (!ok && !a.cancelled) throw new UserError('That code did not work. Sign in again to get a new one.')
  }

  async cancel(): Promise<void> {
    const a = this.attempt
    if (!a) return
    a.cancelled = true
    this.kill(a)
    await a.closed
    this.ended = 'none'
  }

  private kill(a: Attempt) {
    a.ending = true
    a.process.kill('SIGTERM')
    const killer = setTimeout(() => a.process.kill('SIGKILL'), 3000)
    void a.closed.then(() => clearTimeout(killer))
  }

  private open(console: boolean): Attempt {
    const p = spawn(claudeCommand(), ['auth', 'login', ...(console ? ['--console'] : [])], { env: claudeEnv(process.env, this.home), cwd: this.cwd, stdio: ['pipe', 'pipe', 'ignore'] })
    const link = Promise.withResolvers<string>()
    const closed = Promise.withResolvers<boolean>()
    const noLink = () => link.reject(new UserError('Claude Code did not give a sign-in link. Update it, or run `claude` in a terminal and sign in with /login.', 502))
    const a: Attempt = { process: p, console, link: link.promise, closed: closed.promise }
    link.promise.catch(() => { /* whoever asked for the link is told */ })
    const wait = setTimeout(() => { noLink(); this.kill(a) }, LINK_WAIT)
    const limit = setTimeout(() => this.kill(a), GIVE_UP)
    const end = (ok: boolean) => {
      clearTimeout(wait); clearTimeout(limit)
      noLink()
      if (this.attempt === a) { this.attempt = null; this.ended = ok ? 'done' : 'failed' }
      closed.resolve(ok)
    }
    let printed = ''
    p.stdout.setEncoding('utf8').on('data', (d: string) => {
      if (a.url) return
      printed = (printed + d).slice(-16_000)
      const url = signInLink(printed)
      if (url) { a.url = url; clearTimeout(wait); link.resolve(url) }
    })
    p.stdin.on('error', () => { /* the process ended early; its exit is reported */ })
    p.on('error', (e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') link.reject(new UserError(NO_CLAUDE)); end(false) })
    // Not `close`: the browser it opened may hold on to its output.
    p.on('exit', code => end(code === 0))
    return a
  }
}
