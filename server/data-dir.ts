import Database from 'better-sqlite3'
import { existsSync, renameSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The folder of the workbooks. The app used to be called Sheets: its folder and database get the new name once.
 * The file is renamed first, so stopping halfway loses nothing: the next start finishes the move.
 */
export function dataDir(home: string, env: NodeJS.ProcessEnv): string {
  const chosen = env.INKCELL_DATA ?? env.SHEETS_DATA
  if (chosen) { renameDatabase(chosen); return chosen }
  const share = join(home, '.local', 'share'), dir = join(share, 'inkcell'), old = join(share, 'sheets')
  if (existsSync(dir) || !existsSync(old)) { renameDatabase(dir); return dir }
  renameDatabase(old)
  renameSync(old, dir)
  console.log(`Workbooks moved from ${old} to ${dir}`)
  return dir
}

function renameDatabase(dir: string) {
  const old = join(dir, 'sheets.db'), file = join(dir, 'inkcell.db')
  if (!existsSync(old) || existsSync(file)) return
  const db = new Database(old, { timeout: 0 })
  // Leaving WAL mode writes what is pending into the file, and fails while another process has it open.
  try { db.pragma('journal_mode = DELETE') } catch (e) {
    if (!String((e as { code?: string }).code).startsWith('SQLITE_BUSY')) throw e
    throw new Error(`The app is still running under its old name, Sheets. Stop it and start InkCell again, to rename the workbooks in ${dir}.`)
  } finally { db.close() }
  renameSync(old, file)
}
