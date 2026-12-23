import Database from 'better-sqlite3'
import { gunzipSync, gzipSync } from 'node:zlib'
import type { BookInfo, Change, Message, Revision, Snapshot } from '../shared/types.ts'

const KEEP_REVISIONS = 200

export class Store {
  private db: Database.Database

  constructor(path: string) {
    this.db = new Database(path)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('foreign_keys = ON')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS books (id INTEGER PRIMARY KEY, name TEXT NOT NULL, session TEXT, note TEXT NOT NULL DEFAULT '', updated INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS revisions (id INTEGER PRIMARY KEY AUTOINCREMENT, book INTEGER NOT NULL REFERENCES books ON DELETE CASCADE,
        kind TEXT NOT NULL, label TEXT NOT NULL, changes TEXT NOT NULL, snapshot BLOB NOT NULL, created INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS revisions_book ON revisions (book, id);
      CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, book INTEGER NOT NULL REFERENCES books ON DELETE CASCADE,
        role TEXT NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL, revision INTEGER, steps TEXT NOT NULL DEFAULT '[]', created INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS messages_book ON messages (book, id);`)
  }

  close() { this.db.close() }

  books(): BookInfo[] {
    return this.db.prepare('SELECT id, name, updated AS updatedAt FROM books ORDER BY updated DESC').all() as BookInfo[]
  }

  book(id: number): (BookInfo & { session: string | null; note: string }) | undefined {
    return this.db.prepare('SELECT id, name, updated AS updatedAt, session, note FROM books WHERE id = ?').get(id) as never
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
  setSession(id: number, session: string | null) { this.db.prepare('UPDATE books SET session = ? WHERE id = ?').run(session, id) }
  /** Things that happened outside the conversation, told to Claude with the next request. */
  setNote(id: number, note: string) { this.db.prepare('UPDATE books SET note = ? WHERE id = ?').run(note, id) }
  addNote(id: number, line: string) { this.db.prepare('UPDATE books SET note = substr(note || ? || char(10), -2000) WHERE id = ?').run(line, id) }

  addRevision(book: number, kind: Revision['kind'], label: string, changes: Change[], snap: Snapshot): number {
    return this.db.transaction(() => {
      const now = Date.now()
      const id = Number(this.db.prepare('INSERT INTO revisions (book, kind, label, changes, snapshot, created) VALUES (?, ?, ?, ?, ?, ?)')
        .run(book, kind, label.slice(0, 200), JSON.stringify(changes.slice(0, 500)), gzipSync(JSON.stringify(snap), { level: 3 }), now).lastInsertRowid)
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

  addMessage(book: number, m: Pick<Message, 'role' | 'text' | 'status' | 'revisionId'> & { steps?: string[] }) {
    this.db.prepare('INSERT INTO messages (book, role, text, status, revision, steps, created) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(book, m.role, m.text, m.status, m.revisionId, JSON.stringify(m.steps ?? []), Date.now())
  }

  messages(book: number): Message[] {
    const rows = this.db.prepare('SELECT id, role, text, status, revision AS revisionId, steps, created AS createdAt FROM messages WHERE book = ? ORDER BY id').all(book) as (Omit<Message, 'steps'> & { steps: string })[]
    return rows.map(m => ({ ...m, steps: JSON.parse(m.steps) }))
  }
}
