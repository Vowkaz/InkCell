import Database from 'better-sqlite3'
import { gunzipSync, gzipSync } from 'node:zlib'
import type { BookInfo, Change, Finding, Message, Revision, Snapshot } from '../shared/types.ts'

const KEEP_REVISIONS = 200

export class Store {
  private db: Database.Database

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
    const columns = this.db.pragma('table_info(messages)') as { name: string }[]
    if (!columns.some(c => c.name === 'script')) this.db.exec('ALTER TABLE messages ADD COLUMN script TEXT')
    if (!columns.some(c => c.name === 'web')) this.db.exec('ALTER TABLE messages ADD COLUMN web TEXT')
  }

  close() { this.db.close() }

  books(): BookInfo[] {
    return this.db.prepare('SELECT id, name, updated AS updatedAt FROM books ORDER BY updated DESC').all() as BookInfo[]
  }

  book(id: number): BookInfo | undefined {
    return this.db.prepare('SELECT id, name, updated AS updatedAt FROM books WHERE id = ?').get(id) as never
  }

  createBook(name: string, snap: Snapshot, label: string): number {
    return this.db.transaction(() => {
      const id = Number(this.db.prepare('INSERT INTO books (name, updated) VALUES (?, ?)').run(name, Date.now()).lastInsertRowid)
      this.addRevision(id, 'import', label, [], snap)
      return id
    })()
  }

  renameBook(id: number, name: string) { this.db.prepare('UPDATE books SET name = ? WHERE id = ?').run(name, id) }
  deleteBook(id: number) { this.db.prepare('DELETE FROM books WHERE id = ?').run(id) }

  addRevision(book: number, kind: Revision['kind'], label: string, changes: Change[], snap: Snapshot): number {
    return this.db.transaction(() => {
      const now = Date.now()
      const id = Number(this.db.prepare('INSERT INTO revisions (book, kind, label, changes, snapshot, created) VALUES (?, ?, ?, ?, ?, ?)')
        .run(book, kind, label.slice(0, 200), JSON.stringify(changes.slice(0, 2000)), gzipSync(JSON.stringify(snap), { level: 3 }), now).lastInsertRowid)
      this.db.prepare('DELETE FROM revisions WHERE book = ? AND id NOT IN (SELECT id FROM revisions WHERE book = ? ORDER BY id DESC LIMIT ?)').run(book, book, KEEP_REVISIONS)
      this.db.prepare('UPDATE books SET updated = ? WHERE id = ?').run(now, book)
      return id
    })()
  }

  revisions(book: number): Revision[] {
    const rows = this.db.prepare('SELECT id, kind, label, changes, created AS createdAt FROM revisions WHERE book = ? ORDER BY id').all(book) as (Omit<Revision, 'changes'> & { changes: string })[]
    return rows.map(r => ({ ...r, changes: JSON.parse(r.changes) }))
  }

  /** Latest snapshot, or the one just before a given revision. */
  snapshot(book: number, before = Number.MAX_SAFE_INTEGER): Snapshot | undefined {
    const row = this.db.prepare('SELECT snapshot FROM revisions WHERE book = ? AND id < ? ORDER BY id DESC LIMIT 1').get(book, before) as { snapshot: Buffer } | undefined
    return row && JSON.parse(gunzipSync(row.snapshot).toString())
  }

  addMessage(book: number, m: Pick<Message, 'role' | 'text' | 'status' | 'revisionId'> & { steps?: string[]; script?: string | null; web?: Finding[] }) {
    this.db.prepare('INSERT INTO messages (book, role, text, status, revision, steps, script, web, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(book, m.role, m.text, m.status, m.revisionId, JSON.stringify(m.steps ?? []), m.script ?? null, m.web ? JSON.stringify(m.web) : null, Date.now())
  }

  messages(book: number): Message[] {
    const rows = this.db.prepare('SELECT id, role, text, status, revision AS revisionId, steps, script, web, created AS createdAt FROM messages WHERE book = ? ORDER BY id').all(book) as (Omit<Message, 'steps' | 'web'> & { steps: string; web: string | null })[]
    return rows.map(m => ({ ...m, steps: JSON.parse(m.steps), web: m.web ? JSON.parse(m.web) : null }))
  }
}
