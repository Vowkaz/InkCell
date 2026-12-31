import Database from 'better-sqlite3'
import { gunzipSync, gzipSync } from 'node:zlib'
import { Access } from './access.ts'
import { Accounts } from './accounts.ts'
import { Log } from './log.ts'
import type { SavedShare } from './share.ts'
import type { About, Author, BookInfo, Change, Finding, Message, Revision, Snapshot } from '../shared/types.ts'

const KEEP_REVISIONS = 200

export class Store {
  private db: Database.Database
  readonly access: Access
  readonly log: Log
  readonly accounts: Accounts

  constructor(path: string) {
    this.db = new Database(path)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('foreign_keys = ON')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS books (id INTEGER PRIMARY KEY, name TEXT NOT NULL, updated INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS revisions (id INTEGER PRIMARY KEY AUTOINCREMENT, book INTEGER NOT NULL REFERENCES books ON DELETE CASCADE,
        kind TEXT NOT NULL, label TEXT NOT NULL, changes TEXT NOT NULL, snapshot BLOB NOT NULL, created INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS revisions_book ON revisions (book, id);
      CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, book INTEGER NOT NULL REFERENCES books ON DELETE CASCADE,
        role TEXT NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL, revision INTEGER, steps TEXT NOT NULL DEFAULT '[]', created INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS messages_book ON messages (book, id);`)
    // Workbooks from before people had names.
    for (const table of ['revisions', 'messages']) {
      const has = this.db.pragma(`table_info(${table})`) as { name: string }[]
      if (!has.some(c => c.name === 'author')) this.db.exec(`ALTER TABLE ${table} ADD COLUMN author TEXT`)
    }
    const columns = this.db.pragma('table_info(messages)') as { name: string }[]
    if (!columns.some(c => c.name === 'script')) this.db.exec('ALTER TABLE messages ADD COLUMN script TEXT')
    if (!columns.some(c => c.name === 'web')) this.db.exec('ALTER TABLE messages ADD COLUMN web TEXT')
    // Whose conversation it is: null for the owner's, or else a guest or an account.
    if (!columns.some(c => c.name === 'chat')) this.db.exec('ALTER TABLE messages ADD COLUMN chat TEXT')
    const kept = this.db.pragma('table_info(books)') as { name: string }[]
    if (!kept.some(c => c.name === 'about')) this.db.exec('ALTER TABLE books ADD COLUMN about TEXT; ALTER TABLE books ADD COLUMN about_at INTEGER')
    if (!kept.some(c => c.name === 'tabs')) this.db.transaction(() => {
      this.db.exec("ALTER TABLE books ADD COLUMN tabs TEXT NOT NULL DEFAULT '[]'")
      for (const { id } of this.books()) this.setTabs(id, this.snapshot(id))
    })()
    this.access = new Access(this.db)
    this.log = new Log(this.db)
    this.accounts = new Accounts(this.db, this.log)
  }

  close() { this.db.close() }
  get isOpen() { return this.db.open }

  /** The sharing that is on, if any. */
  share(): SavedShare | null {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = 'share'").get() as { value: string } | undefined
    return row ? JSON.parse(row.value) as SavedShare : null
  }
  setShare(saved: SavedShare | null) {
    if (saved) this.db.prepare("INSERT INTO settings (key, value) VALUES ('share', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(JSON.stringify(saved))
    else this.db.prepare("DELETE FROM settings WHERE key = 'share'").run()
  }

  books(): BookInfo[] {
    return this.db.prepare('SELECT id, name, updated AS updatedAt FROM books ORDER BY updated DESC').all() as BookInfo[]
  }

  book(id: number): BookInfo | undefined {
    return this.db.prepare('SELECT id, name, updated AS updatedAt FROM books WHERE id = ?').get(id) as never
  }

  /** What a workbook is for, and when that was last checked. Only agents get it. */
  about(id: number): About {
    const row = this.db.prepare('SELECT about, about_at AS aboutAt, tabs FROM books WHERE id = ?').get(id) as { about: string | null; aboutAt: number | null; tabs: string } | undefined
    return { about: row?.about ?? null, aboutAt: row?.aboutAt ?? null, tabNames: JSON.parse(row?.tabs ?? '[]') }
  }
  /** Kept apart from the snapshot, so that the list does not unpack every workbook. */
  private setTabs(id: number, snap?: Snapshot) { this.db.prepare('UPDATE books SET tabs = ? WHERE id = ?').run(JSON.stringify(snap?.tabs.map(t => t.name) ?? []), id) }
  setAbout(id: number, about: string | null, at: number) { this.db.prepare('UPDATE books SET about = ?, about_at = ? WHERE id = ?').run(about, at, id) }

  createBook(name: string, snap: Snapshot, label: string, by: Author | null = null): number {
    return this.db.transaction(() => {
      const id = Number(this.db.prepare('INSERT INTO books (name, updated) VALUES (?, ?)').run(name, Date.now()).lastInsertRowid)
      this.addRevision(id, 'import', label, [], snap, by)
      return id
    })()
  }

  renameBook(id: number, name: string) { this.db.prepare('UPDATE books SET name = ? WHERE id = ?').run(name, id) }
  deleteBook(id: number) { this.db.prepare('DELETE FROM books WHERE id = ?').run(id) }

  addRevision(book: number, kind: Revision['kind'], label: string, changes: Change[], snap: Snapshot, by: Author | null = null): number {
    return this.db.transaction(() => {
      const now = Date.now()
      const id = Number(this.db.prepare('INSERT INTO revisions (book, kind, label, changes, snapshot, created, author) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(book, kind, label.slice(0, 200), JSON.stringify(changes.slice(0, 2000)), gzipSync(JSON.stringify(snap), { level: 3 }), now, by && JSON.stringify(by)).lastInsertRowid)
      this.db.prepare('DELETE FROM revisions WHERE book = ? AND id NOT IN (SELECT id FROM revisions WHERE book = ? ORDER BY id DESC LIMIT ?)').run(book, book, KEEP_REVISIONS)
      this.db.prepare('UPDATE books SET updated = ? WHERE id = ?').run(now, book)
      this.setTabs(book, snap)
      return id
    })()
  }

  revisions(book: number): Revision[] {
    const rows = this.db.prepare('SELECT id, kind, label, changes, created AS createdAt, author FROM revisions WHERE book = ? ORDER BY id').all(book) as (Omit<Revision, 'changes' | 'author'> & { changes: string; author: string | null })[]
    return rows.map(r => ({ ...r, changes: JSON.parse(r.changes), author: r.author ? JSON.parse(r.author) : null }))
  }

  /** Latest snapshot, or the one just before a given revision. */
  snapshot(book: number, before = Number.MAX_SAFE_INTEGER): Snapshot | undefined {
    const row = this.db.prepare('SELECT snapshot FROM revisions WHERE book = ? AND id < ? ORDER BY id DESC LIMIT 1').get(book, before) as { snapshot: Buffer } | undefined
    return row && JSON.parse(gunzipSync(row.snapshot).toString())
  }

  addMessage(book: number, m: Pick<Message, 'role' | 'text' | 'status' | 'revisionId'> & { steps?: string[]; script?: string | null; web?: Finding[]; author?: Author | null; chat?: string | null }) {
    this.db.prepare('INSERT INTO messages (book, role, text, status, revision, steps, script, web, created, author, chat) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(book, m.role, m.text, m.status, m.revisionId, JSON.stringify(m.steps ?? []), m.script ?? null, m.web ? JSON.stringify(m.web) : null, Date.now(), m.author ? JSON.stringify(m.author) : null, m.chat ?? null)
  }

  messages(book: number, chat: string | null = null, old = false): Message[] {
    const rows = this.db.prepare('SELECT id, role, text, status, revision AS revisionId, steps, script, web, created AS createdAt, author FROM messages WHERE book = ? AND (chat IS ? OR (chat IS NULL AND ?)) ORDER BY id').all(book, chat, old ? 1 : 0) as (Omit<Message, 'steps' | 'web' | 'author'> & { steps: string; web: string | null; author: string | null })[]
    return rows.map(m => ({ ...m, steps: JSON.parse(m.steps), web: m.web ? JSON.parse(m.web) : null, author: m.author ? JSON.parse(m.author) : null }))
  }
}
