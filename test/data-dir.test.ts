import { afterEach, beforeEach, expect, test } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dataDir } from '../server/data-dir.ts'
import { Store } from '../server/store.ts'

let home: string, old: string, now: string
const snap = { tabs: [] } as never
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'inkcell-home-'))
  old = join(home, '.local/share/sheets'); now = join(home, '.local/share/inkcell')
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

test('the folder of the old name is moved with its workbooks', () => {
  mkdirSync(old, { recursive: true })
  const before = new Store(join(old, 'sheets.db')); before.createBook('Budget', snap, 'New'); before.close()
  expect(dataDir(home, {})).toBe(now)
  expect(existsSync(old)).toBe(false)
  const after = new Store(join(now, 'inkcell.db'))
  expect(after.books().map(b => b.name)).toEqual(['Budget'])
  after.close()
  expect(dataDir(home, {})).toBe(now)
})

test('nothing moves while the old app is open', () => {
  mkdirSync(old, { recursive: true })
  const open = new Store(join(old, 'sheets.db')); open.createBook('Budget', snap, 'New')
  expect(() => dataDir(home, {})).toThrow('still running')
  expect(existsSync(now)).toBe(false)
  expect(open.books()).toHaveLength(1)
  open.close()
})

test('a chosen folder stays where it is and only its database is renamed', () => {
  mkdirSync(old, { recursive: true })
  const before = new Store(join(old, 'sheets.db')); before.createBook('Budget', snap, 'New'); before.close()
  expect(dataDir(home, { SHEETS_DATA: old })).toBe(old)
  const after = new Store(join(old, 'inkcell.db'))
  expect(after.books()).toHaveLength(1)
  after.close()
})

test('an existing new folder is never replaced, and a chosen folder never moves', () => {
  mkdirSync(old, { recursive: true })
  expect(dataDir(home, { INKCELL_DATA: '/a', SHEETS_DATA: '/b' })).toBe('/a')
  expect(dataDir(home, { SHEETS_DATA: '/b' })).toBe('/b')
  expect(existsSync(old)).toBe(true)
  mkdirSync(now)
  expect(dataDir(home, {})).toBe(now)
  expect(existsSync(old)).toBe(true)
})
