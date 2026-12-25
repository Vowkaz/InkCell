import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { logOut } from './claude.ts'
import { SignIn } from './login.ts'

/** Someone with a Claude account of their own: a guest, or a person of the team. `home` is where Claude Code keeps it. */
export interface OwnClaude { id: string; home: string }

/** The Claude account of each person. Claude Code signs in and keeps it, in a folder for each one, so that nobody uses the account of another or of the owner. */
export class OwnClaudes {
  private signIns = new Map<string, SignIn>()
  constructor(private root: string, private cwd: string) {}

  get(id: string): OwnClaude {
    const home = join(this.root, id)
    mkdirSync(home, { recursive: true, mode: 0o700 })
    return { id, home }
  }

  signIn(id: string): SignIn {
    let s = this.signIns.get(id)
    if (!s) this.signIns.set(id, s = new SignIn(this.cwd, this.get(id).home))
    return s
  }

  async cancel() { await Promise.all([...this.signIns.values()].map(s => s.cancel())) }

  /** Signs someone out who could no longer do it themselves. */
  async forget(id: string) {
    await this.signIns.get(id)?.cancel()
    this.signIns.delete(id)
    const home = join(this.root, id)
    if (!existsSync(home)) return
    await logOut(home)
    rmSync(home, { recursive: true, force: true })
  }

  async forgetAll() { if (existsSync(this.root)) await Promise.all(readdirSync(this.root).map(id => this.forget(id))) }
}
