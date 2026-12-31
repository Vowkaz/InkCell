import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { beforeEach, expect, it } from 'vitest'
import { Store } from '../server/store.ts'
import type { BookInfo } from '../shared/types.ts'
import { agent, call, ctx, dir, id, member, team, write } from './team-kit.ts'

const bot = { 'x-inkcell-agent': 'Sales' }
const replies = (...r: unknown[]) => writeFileSync(join(dir, 'replies'), JSON.stringify(r))
const calls = () => (existsSync(join(dir, 'log')) ? readFileSync(join(dir, 'log'), 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [])
const listed = async (headers: Record<string, string>) => (await (await call('GET', '/api/books', undefined, headers)).json() as BookInfo[]).find(b => b.id === id)!
const now = () => ctx.books.abouts.now(id)
const signIn = (account: number) => { writeFileSync(join(dir, 'accounts', `account-${account}`, 'signed-in'), '') }

beforeEach(() => { process.env.FAKE_LOG = join(dir, 'log'); process.env.FAKE_REPLIES = join(dir, 'replies') })

it('tells agents, and only them, what a workbook is for', async () => {
  replies('Expenses of the\nsales team.')
  await write({}, 'Expense'); await write({}, 'Expenses'); await now()
  expect(calls()).toHaveLength(1)
  expect(calls()[0]).toMatchObject({ tools: '', saved: false, input: expect.stringContaining('Expenses') })
  const b = await listed(bot)
  expect(b.about).toBe('Expenses of the sales team.'); expect(b.aboutAt).toBeGreaterThanOrEqual(b.updatedAt)
  expect(await listed({})).not.toHaveProperty('about')
})

it('keeps it when it is still right, changes it when it is not, and shows when it could not be checked', async () => {
  replies('Expenses.', 'OK', 'Stock of the shop.', { fail: 'limit reached' })
  await write({}, 'a'); await now()
  await write({}, 'b'); await now()
  expect(calls()[1].input).toContain('<current_description>Expenses.</current_description>')
  expect((await listed(bot)).about).toBe('Expenses.')
  await write(bot, 'c'); await now(); expect((await listed(bot)).about).toBe('Stock of the shop.')
  await new Promise(r => setTimeout(r, 5))
  await write({}, 'd'); await now()
  const b = await listed(bot)
  expect(b.about).toBe('Stock of the shop.'); expect(b.aboutAt).toBeLessThan(b.updatedAt)
})

it('checks after a request to Claude, and spends nothing on an empty workbook', async () => {
  await now(); expect(calls()).toHaveLength(0)
  replies('```js\nsheet("Sheet1").set("A1", "Stock")\n```', 'OK', 'Stock.')
  await call('POST', `/api/books/${id}/messages`, { text: 'do it' }); await ctx.books.settled(id); await now()
  expect((await listed(bot)).about).toBe('Stock.')
})

it('lists the tabs for agents, as they are now', async () => {
  expect((await listed(bot)).tabNames).toEqual(['Sheet1']); expect(await listed({})).not.toHaveProperty('tabNames')
  const snap = ctx.books.snapshot(id)
  ctx.books.store.addRevision(id, 'claude', 'rename', [], { ...snap, tabs: snap.tabs.map(t => ({ ...t, name: 'September' })) })
  expect((await listed(bot)).tabNames).toEqual(['September'])
})

it('fills in the tabs of workbooks from before', () => {
  const path = join(dir, 'old.db'), old = new Store(path)
  const book = old.createBook('Old', ctx.books.snapshot(id), 'Created')
  old.close()
  const db = new Database(path); db.exec('ALTER TABLE books DROP COLUMN tabs'); db.close()
  const now = new Store(path)
  expect(now.about(book).tabNames).toEqual(['Sheet1'])
  now.close()
})

it('drops the check of a workbook that was deleted', async () => {
  replies('Expenses.')
  await write({}, 'a'); await call('DELETE', `/api/books/${id}`); await now()
  expect(calls()).toHaveLength(0)
})

it('in team mode, uses the account of the person who made the change, and none for an agent', async () => {
  const ana = await team(), bia = await member(ana), sales = await agent(ana)
  replies('Expenses.')
  await write(sales.headers, 'a'); await now()
  expect(calls()).toHaveLength(0)
  await write(bia.headers, 'b'); signIn(bia.id); await now()
  expect(calls()).toMatchObject([{ home: join(dir, 'accounts', `account-${bia.id}`) }])
  expect((await listed(sales.headers)).about).toBe('Expenses.')
  expect(await listed(ana)).not.toHaveProperty('about'); expect(await listed({ ...ana, ...bot })).not.toHaveProperty('about')
})

it('sends nothing for who lost the access before the check', async () => {
  const ana = await team(), bia = await member(ana)
  replies('Expenses.')
  await write(bia.headers, 'a'); signIn(bia.id)
  await call('PUT', `/api/books/${id}/access`, { account: bia.id, role: null }, ana); await now()
  expect(calls()).toHaveLength(0)
})
