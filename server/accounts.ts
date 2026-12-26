import type Database from 'better-sqlite3'
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync } from 'node:fs'
import type { Account, Author } from '../shared/types.ts'
import { UserError } from './errors.ts'
import type { Log } from './log.ts'

const HOUR = 3_600_000
const INVITE_LASTS = 72 * HOUR, SESSION_LASTS = 30 * 24 * HOUR
const WINDOW = HOUR / 4, TRIES = 10, ADDRESS_TRIES = 30
/** Guesses at one name from everywhere. High, or anyone could keep a colleague out. */
const NAME_TRIES = 100
export const MIN_PASSWORD = 10

const secret = () => randomBytes(32).toString('base64url')
/** Enough for codes and keys, which are too long to guess. Passwords go through `scrypt`. */
const digest = (s: string) => createHash('sha256').update(s).digest('hex')

/** What a password costs to check. It is saved with each one, so it can go up later. */
const COST = { N: 2 ** 15, r: 8, p: 3 }
const derive = (password: string, salt: Buffer, { N, r, p }: typeof COST) => new Promise<Buffer>((done, fail) => {
  scrypt(password.normalize('NFKC'), salt, 32, { N, r, p, maxmem: 256 * N * r }, (e, key) => (e ? fail(e) : done(key)))
})
async function seal(password: string): Promise<string> {
  const salt = randomBytes(16)
  return ['scrypt', COST.N, COST.r, COST.p, salt.toString('base64url'), (await derive(password, salt, COST)).toString('base64url')].join('$')
}
async function matches(password: string, sealed: string): Promise<boolean> {
  const [, N, r, p, salt, key] = sealed.split('$')
  return timingSafeEqual(await derive(password, Buffer.from(salt!, 'base64url'), { N: Number(N), r: Number(r), p: Number(p) }), Buffer.from(key!, 'base64url'))
}
/** Checked when there is no such account, so that the time it takes does not tell. */
const nobody = seal(secret())

export const cleanName = (s: string) => s.replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, 40).trim()
const keyOf = (name: string) => cleanName(name).normalize('NFKC').toLowerCase()

interface Row { id: number; name: string; kind: 'person' | 'agent'; admin: number; secret: string | null; cancelled: number | null }

/** Who can come in when team mode is on. The database only has hashes: a code or a key is shown once.
 * Everything is read from it each time, because the command that turns the mode on and off is another process. */
export class Accounts {
  private tries = new Map<string, { n: number; until: number }>()

  constructor(private db: Database.Database, private log: Log) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS accounts (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, key TEXT NOT NULL UNIQUE, kind TEXT NOT NULL,
        admin INTEGER NOT NULL DEFAULT 0, secret TEXT, cancelled INTEGER, created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS invites (hash TEXT PRIMARY KEY, account INTEGER NOT NULL REFERENCES accounts ON DELETE CASCADE, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, account INTEGER NOT NULL REFERENCES accounts ON DELETE CASCADE, expires INTEGER NOT NULL);`)
  }

  on(): boolean { return !!this.db.prepare("SELECT 1 FROM settings WHERE key = 'team' AND value = 'on'").get() }

  /** Goes up each time the mode changes, so that nothing let in before counts after, even if the mode is back to what it was. */
  era(): number { return Number((this.db.prepare("SELECT value FROM settings WHERE key = 'era'").get() as { value: string } | undefined)?.value ?? 0) }

  /** Turns team mode on. The invitation is for the first administrator, and there is none if someone already is. */
  turnOn(name?: string): { name: string; invite: string } | null {
    this.closeFiles()
    return this.db.transaction(() => {
      let made = null
      if (!this.hasAdmin()) {
        const id = this.first(name)
        made = { name: this.row(id).name, invite: this.invite(id) }
      }
      this.set('on')
      return made
    }).immediate()
  }
  turnOff() { this.db.transaction(() => this.set('off')).immediate() }

  /** Turns it on from the page, and lets that person in. If there are administrators from before, only one of them can. */
  async turnOnAs(name: string, password: string, address: string): Promise<string> {
    const already = () => new UserError('Team mode is already on.', 409)
    if (this.on()) throw already()
    const known = this.hasAdmin(), row = known ? await this.check(name, password, address, 'enter') : null
    if (known && !row?.admin) { this.log.add('sign-in-failed', { who: this.find(name), address }); throw new UserError('The name or the password is wrong.', 401) }
    const sealed = known ? null : await this.newPassword(password)
    this.closeFiles()
    return this.db.transaction(() => {
      // Something else may have turned it on, or made an administrator, while the password was being worked on.
      if (this.on() || this.hasAdmin() !== known) throw already()
      const id = row?.id ?? this.first(name, true)
      if (sealed) {
        this.db.prepare('UPDATE accounts SET secret = ?, cancelled = NULL WHERE id = ?').run(sealed, id)
        this.db.prepare('DELETE FROM invites WHERE account = ?').run(id)
      }
      this.set('on', this.row(id))
      return this.session(id)
    }).immediate()
  }
  /** Turns it off from the page. The password is asked again, so an open session is not enough. */
  async turnOffAs(me: Account, password: string, address: string) {
    const row = await this.check(me.name, password, address, 'change')
    if (!row?.admin) { this.log.add('sign-in-failed', { who: me, address }); throw new UserError('The current password is wrong.', 403) }
    this.db.transaction(() => this.set('off', row)).immediate()
  }

  hasAdmin(): boolean { return !!this.admins() }
  /** The account of the first administrator, new or from before, still without a way in. */
  private first(name = '', byPage = false): number {
    if (!keyOf(name)) throw new UserError('Give the name of the first administrator.')
    const old = this.find(name)
    if (old?.kind === 'agent') throw new UserError('There is already an account with that name.', 409)
    const id = old?.id ?? this.insert(name, 'person', true)
    this.log.add(old ? 'account-renewed' : 'account-added', { subject: this.row(id).name, role: 'manage', ...(byPage && { who: this.row(id) }) })
    // One invited before and never in may be a name typed wrong.
    this.db.prepare('DELETE FROM invites WHERE account IN (SELECT id FROM accounts WHERE admin = 1)').run()
    this.db.prepare('UPDATE accounts SET admin = (id = ?) WHERE admin = 1 OR id = ?').run(id, id)
    return id
  }
  /** Before the first secret goes in: other users of this computer could read the file. */
  private closeFiles() {
    for (const f of ['', '-wal', '-shm'].map(x => this.db.name + x)) if (existsSync(f)) chmodSync(f, 0o600)
  }
  /** Sessions do not outlive a change of mode. */
  private set(value: 'on' | 'off', who?: Row) {
    if (this.on() === (value === 'on')) return
    this.db.prepare("INSERT INTO settings (key, value) VALUES ('era', '1') ON CONFLICT (key) DO UPDATE SET value = value + 1").run()
    this.db.prepare("INSERT INTO settings (key, value) VALUES ('team', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(value)
    this.db.prepare('DELETE FROM sessions').run()
    this.log.add(`team-${value}`, { who })
  }

  /** A new invitation by name, for the command on the computer. */
  inviteByName(name: string): string {
    const row = this.find(name)
    if (row?.kind !== 'person') throw new UserError('This account does not exist.', 404)
    this.log.add('account-renewed', { subject: row.name })
    return this.invite(row.id)
  }

  /** Administrators who can come in now. An invitation that nobody took does not count. */
  private admins(but = 0): number {
    return (this.db.prepare('SELECT count(*) AS n FROM accounts WHERE admin = 1 AND secret IS NOT NULL AND cancelled IS NULL AND id <> ?').get(but) as { n: number }).n
  }
  private find(name: string) { return this.db.prepare('SELECT * FROM accounts WHERE key = ?').get(keyOf(name)) as Row | undefined }
  get(id: number): Account { return this.view(this.row(id)) }
  private row(id: number): Row {
    const row = this.db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as Row | undefined
    if (!row) throw new UserError('This account does not exist.', 404)
    return row
  }
  private insert(name: string, kind: Row['kind'], admin: boolean): number {
    if (this.find(name)) throw new UserError('There is already an account with that name.', 409)
    return Number(this.db.prepare('INSERT INTO accounts (name, key, kind, admin, created) VALUES (?, ?, ?, ?, ?)').run(cleanName(name), keyOf(name), kind, admin ? 1 : 0, Date.now()).lastInsertRowid)
  }
  private view(r: Row): Account { return { id: r.id, name: r.name, kind: r.kind, admin: !!r.admin, status: r.cancelled ? 'cancelled' : r.secret ? 'active' : 'invited' } }

  list(): Account[] { return (this.db.prepare('SELECT * FROM accounts ORDER BY id').all() as Row[]).map(r => this.view(r)) }

  add(name: string, kind: Row['kind'], admin: boolean) {
    return this.db.transaction(() => this.renew(this.insert(name, kind, admin)))()
  }

  /** A new key for an agent, or a new invitation for a person who forgot the password or comes back. Only this answer has it. */
  renew(id: number): { id: number; key: string } | { id: number; invite: string } {
    if (this.row(id).kind === 'person') return { id, invite: this.invite(id) }
    const key = `ink_${secret()}`
    this.db.prepare('UPDATE accounts SET secret = ?, cancelled = NULL WHERE id = ?').run(digest(key), id)
    return { id, key }
  }
  private invite(id: number): string {
    const code = secret()
    this.db.prepare('DELETE FROM invites WHERE account = ? OR expires <= ?').run(id, Date.now())
    this.db.prepare('INSERT INTO invites (hash, account, expires) VALUES (?, ?, ?)').run(digest(code), id, Date.now() + INVITE_LASTS)
    return code
  }

  /** The account stays, because the history has its name, and nobody else can take it. */
  cancel(id: number) {
    this.db.transaction(() => {
      const row = this.row(id)
      if (row.admin && !this.admins(id)) throw new UserError('This is the last administrator. Add another one first.', 409)
      this.db.prepare('UPDATE accounts SET cancelled = ?, secret = NULL WHERE id = ?').run(Date.now(), id)
      this.db.prepare('DELETE FROM sessions WHERE account = ?').run(id)
      this.db.prepare('DELETE FROM invites WHERE account = ?').run(id)
      this.db.prepare('DELETE FROM grants WHERE account = ?').run(id)
    })()
  }

  /** Sets the password with an invitation, which works once. Whoever was in with the old password is out. */
  async accept(code: string, password: string): Promise<string> {
    const dead = () => new UserError('This invitation no longer works. Ask an administrator for a new one.', 404)
    if (!this.db.prepare('SELECT 1 FROM invites WHERE hash = ? AND expires > ?').get(digest(code), Date.now())) throw dead()
    const sealed = await this.newPassword(password)
    return this.db.transaction(() => {
      const used = this.db.prepare('DELETE FROM invites WHERE hash = ? AND expires > ? RETURNING account').get(digest(code), Date.now()) as { account: number } | undefined
      if (!used) throw dead()
      this.db.prepare('UPDATE accounts SET secret = ?, cancelled = NULL WHERE id = ?').run(sealed, used.account)
      this.db.prepare('DELETE FROM sessions WHERE account = ?').run(used.account)
      this.log.add('joined', { who: this.row(used.account) })
      return this.session(used.account)
    })()
  }

  /** A new account for who came by a link. `enter` gives it the workbook, or stops everything if the link ended meanwhile. */
  async join(name: string, password: string, enter: (who: Account) => void): Promise<string> {
    if (this.find(name)) throw new UserError('There is already an account with that name.', 409)
    const sealed = await this.newPassword(password)
    return this.db.transaction(() => {
      const id = this.insert(name, 'person', false)
      this.db.prepare('UPDATE accounts SET secret = ? WHERE id = ?').run(sealed, id)
      const who = this.get(id)
      this.log.add('account-added', { who, subject: who.name })
      enter(who)
      return this.session(id)
    })()
  }

  async signIn(name: string, password: string, address: string): Promise<string> {
    const row = await this.check(name, password, address, 'enter')
    // Only the name of an account: people type passwords in the wrong box.
    if (!row) { this.log.add('sign-in-failed', { who: this.find(name), address }); throw new UserError('The name or the password is wrong.', 401) }
    this.log.add('signed-in', { who: row })
    return this.session(row.id)
  }

  /** Ends every other session of the account. */
  async changePassword(me: Account, old: string, password: string, address: string, token: string) {
    const row = await this.check(me.name, old, address, 'change')
    if (!row) { this.log.add('sign-in-failed', { who: me, address }); throw new UserError('The current password is wrong.', 403) }
    const sealed = await this.newPassword(password)
    this.db.transaction(() => {
      // Something else may have changed it, or cancelled the account, in the meantime.
      if (!this.db.prepare('UPDATE accounts SET secret = ? WHERE id = ? AND secret = ?').run(sealed, me.id, row.secret).changes) throw new UserError('The current password is wrong.', 403)
      this.db.prepare('DELETE FROM sessions WHERE account = ? AND hash <> ?').run(me.id, digest(token))
      this.db.prepare('DELETE FROM invites WHERE account = ?').run(me.id)
      this.log.add('password-changed', { who: me })
    })()
  }

  private newPassword(password: string) {
    if ([...password].length < MIN_PASSWORD) throw new UserError(`The password needs at least ${MIN_PASSWORD} characters.`)
    return seal(password)
  }

  /** The account, if the password is right. Each try counts before the slow part, so many at once do not get around the limit. */
  private async check(name: string, password: string, address: string, what: 'enter' | 'change'): Promise<Row | null> {
    const now = Date.now()
    for (const [k, t] of this.tries) if (t.until <= now) this.tries.delete(k)
    const key = `${what} ${digest(keyOf(name))}`
    const limits = [[`${key} ${address}`, TRIES], [key, NAME_TRIES], [`address ${address}`, ADDRESS_TRIES]] as const
    if (limits.some(([k, max]) => (this.tries.get(k)?.n ?? 0) >= max)) throw new UserError('Too many attempts. Wait 15 minutes and try again.', 429)
    const counted = limits.map(([k]) => { const t = this.tries.get(k) ?? { n: 0, until: now + WINDOW }; t.n++; this.tries.set(k, t); return t })
    const before = this.find(name), sealed = before?.kind === 'person' ? before.secret : null
    const right = await matches(password, sealed ?? await nobody)
    // It may have been cancelled or changed while the password was being checked.
    const row = this.find(name)
    if (!right || !sealed || row?.secret !== sealed) return null
    this.tries.delete(limits[0][0])
    counted[1]!.n--
    counted[2]!.n--
    return row
  }

  private session(account: number): string {
    const token = secret()
    this.db.prepare('DELETE FROM sessions WHERE expires <= ?').run(Date.now())
    this.db.prepare('INSERT INTO sessions (hash, account, expires) VALUES (?, ?, ?)').run(digest(token), account, Date.now() + SESSION_LASTS)
    return token
  }
  signOut(token: string): boolean { return !!this.db.prepare('DELETE FROM sessions WHERE hash = ?').run(digest(token)).changes }

  bySession(token: string): Account | null {
    const row = this.db.prepare('SELECT a.* FROM sessions s JOIN accounts a ON a.id = s.account WHERE s.hash = ? AND s.expires > ? AND a.cancelled IS NULL').get(digest(token), Date.now()) as Row | undefined
    return row ? this.view(row) : null
  }
  byKey(key: string): Account | null {
    const row = this.db.prepare("SELECT * FROM accounts WHERE kind = 'agent' AND secret = ? AND cancelled IS NULL").get(digest(key)) as Row | undefined
    return row ? this.view(row) : null
  }
}

/** How the history calls an account. The names people type in personal mode never get an id like this. */
export const accountId = (id: number) => `account-${id}`
export const authorOf = (a: Account): Author => ({ id: accountId(a.id), name: a.name, ...(a.kind === 'agent' && { agent: true as const }) })

const COOKIE = 'inkcell_session'
export const sessionOf = (cookie = '') => cookie.split(/; */).find(c => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? ''
/** Without a token, the cookie that makes the browser forget it. */
export const sessionCookie = (token: string, secure: boolean) => `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${token ? SESSION_LASTS / 1000 : 0}${secure ? '; Secure' : ''}`
