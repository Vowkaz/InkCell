import type Database from 'better-sqlite3'
import type { AccessState, Account, Role } from '../shared/types.ts'
import { UserError } from './errors.ts'

const RANK: Record<Role, number> = { read: 1, edit: 2, manage: 3 }
export const covers = (has: Role, needs: Role) => RANK[has] >= RANK[needs]
/** Stands for every person of the team. No account has this number. */
const TEAM = 0

/** Who can open each workbook in team mode. Administrators open all of them, and are not written here. */
export class Access {
  constructor(private db: Database.Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS grants (book INTEGER NOT NULL REFERENCES books ON DELETE CASCADE, account INTEGER NOT NULL, role TEXT NOT NULL, PRIMARY KEY (book, account)) WITHOUT ROWID`)
  }

  private granted(book: number, account: number) { return (this.db.prepare('SELECT role FROM grants WHERE book = ? AND account = ?').get(book, account) as { role: Role } | undefined)?.role ?? null }

  /** The higher of what the account and the whole team can do. An agent is not part of the team: it only has what it was given. */
  role(book: number, who: Account): Role | null {
    if (who.admin) return 'manage'
    const own = this.granted(book, who.id), team = who.kind === 'person' ? this.granted(book, TEAM) : null
    return own && team ? (covers(own, team) ? own : team) : own ?? team
  }

  /** Says whether anything changed. Null takes the access away. An agent may follow text it reads, so it never decides who else comes in. */
  set(book: number, who: Account | number | 'team', role: Role | null): boolean {
    if (typeof who === 'object' && who.admin) throw new UserError('Administrators can already open every workbook.')
    if (role === 'manage' && (who === 'team' || (typeof who === 'object' && who.kind === 'agent'))) throw new UserError('Only a person can manage a workbook.')
    const id = who === 'team' ? TEAM : typeof who === 'object' ? who.id : who
    if (this.granted(book, id) === role) return false
    if (!role) this.db.prepare('DELETE FROM grants WHERE book = ? AND account = ?').run(book, id)
    else this.db.prepare('INSERT INTO grants (book, account, role) VALUES (?, ?, ?) ON CONFLICT (book, account) DO UPDATE SET role = excluded.role').run(book, id, role)
    return true
  }

  state(book: number, accounts: Account[]): AccessState {
    return { team: this.granted(book, TEAM), accounts: accounts.filter(a => a.status !== 'cancelled').map(a => ({ id: a.id, name: a.name, kind: a.kind, admin: a.admin, role: a.admin ? 'manage' : this.granted(book, a.id) })) }
  }
}
