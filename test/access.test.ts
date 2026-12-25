import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { buildApp } from '../server/app.ts'
import type { AccessState, BookInfo, LogEntry } from '../shared/types.ts'
import { accept, add, agent, call, cookieOf, ctx, dir, held, id, member, PASSWORD, signIn, team, watch, write } from './team-kit.ts'

type Headers = Record<string, string>
const status = async (headers: Headers, method: string, path = '', body?: object) => (await call(method, `/api/books/${id}${path}`, body, headers)).status
const cells = '/cells?tab=Sheet1&r1=0&c1=0&r2=0&c2=0'
const give = (headers: Headers, account: number | 'team', role: string | null) => status(headers, 'PUT', '/access', { account, role })
const list = async (headers: Headers) => await (await call('GET', '/api/books', undefined, headers)).json() as BookInfo[]
const log = async (headers: Headers, query = '') => await (await call('GET', `/api/log${query}`, undefined, headers)).json() as LogEntry[]
const what = (all: LogEntry[]) => all.map(e => [e.event, e.who?.name ?? null, e.subject]).reverse()

it('hides a workbook from who has no access to it, as if it did not exist', async () => {
  const ana = await team(), bia = await member(ana, 'Bia', null)
  expect(await list(bia.headers)).toEqual([]); expect(await list(ana)).toMatchObject([{ id, role: 'manage' }])
  const routes = ctx.routes.filter(r => r.includes('/api/books/:id'))
  for (const r of routes) {
    const [method, url] = r.split(' ') as [string, string], here = await call(method, url.replace(':id', `${id}`), undefined, bia.headers), nowhere = await call(method, url.replace(':id', '999'), undefined, bia.headers)
    expect([403, 404], r).toContain(here.status)
    expect([here.status, await here.text()], r).toEqual([nowhere.status, await nowhere.text()])
  }
})

it('lets each role do its part', async () => {
  const ana = await team(), bia = await member(ana, 'Bia', null)
  const tries = async () => [await status(bia.headers, 'GET', cells), await status(bia.headers, 'GET', '/export?format=csv'), (await write(bia.headers)).status, await status(bia.headers, 'PATCH', '', { name: 'New' }), await status(bia.headers, 'GET', '/access'), await status(bia.headers, 'DELETE')]
  await give(ana, bia.id, 'read'); expect(await tries()).toEqual([200, 200, 403, 403, 403, 403])
  await give(ana, bia.id, 'edit'); expect(await tries()).toEqual([200, 200, 204, 204, 403, 403])
  await give(ana, bia.id, 'manage'); expect(await tries()).toEqual([200, 200, 204, 204, 200, 403])
  expect(await list(bia.headers)).toMatchObject([{ id, role: 'manage' }])
  await give(ana, bia.id, null); expect(await tries()).toEqual([404, 404, 404, 404, 404, 403])
})

it('refuses every change to who only reads, and the access to who only edits', async () => {
  const ana = await team(), bia = await member(ana, 'Bia', 'read'), caio = await member(ana, 'Caio', 'edit')
  const writes = ctx.routes.filter(r => /^(PUT|POST|PATCH|DELETE) \/api\/books\/:id/.test(r) && !r.endsWith('/presence'))
  expect(writes.length).toBeGreaterThan(15)
  for (const r of writes) { const [method, url] = r.split(' ') as [string, string]; expect((await call(method, url.replace(':id', `${id}`), undefined, bia.headers)).status, r).toBe(403) }
  for (const method of ['GET', 'PUT']) expect(await status(caio.headers, method, '/access')).toBe(403)
  // The role goes away while the change is still arriving.
  expect(await held(caio.headers, () => give(ana, caio.id, 'read'))).toBe(403)
  expect(ctx.books.state(id).revisions).toHaveLength(1)
})

it('tells members too that a workbook was deleted', async () => {
  const ana = await team(), bia = await member(ana), hers = await watch(bia.headers)
  await status(ana, 'DELETE')
  await expect.poll(() => hers.events.at(-1)?.type).toBe('gone')
})

it('only writes down what really changed', async () => {
  ctx.accounts.turnOn('Anna')
  const ana = await team(), bia = await member(ana), bot = await agent(ana), eva = await add(ana, { name: 'Eva', kind: 'person', admin: true })
  await status(bia.headers, 'PATCH', '', { name: 'Test' })
  await give(ana, bia.id, 'edit'); await give(ana, 'team', null)
  expect(await give(ana, eva.id, 'read')).toBe(400)
  await call('DELETE', '/api/session', undefined, bot.headers)
  await status(bia.headers, 'HEAD', '/export?format=csv')
  const all = await log(ana)
  expect(what(all)).toEqual([['account-added', null, 'Anna'], ['team-on', null, null], ['account-added', null, 'Ana'], ['joined', 'Ana', null],
    ['account-added', 'Ana', 'Bia'], ['joined', 'Bia', null], ['account-added', 'Ana', 'Sales'], ['account-added', 'Ana', 'Eva']])
  // Who was made an administrator.
  expect(all.filter(e => e.role === 'manage').map(e => e.subject)).toEqual(['Eva', 'Ana', 'Anna'])
  await call('DELETE', '/api/session', undefined, bia.headers); expect(what(await log(ana)).at(-1)).toEqual(['signed-out', 'Bia', null])
})

it('opens a workbook to every person of the team, but not to agents', async () => {
  const ana = await team(), bia = await member(ana, 'Bia', null), bot = await agent(ana, 'Sales', null)
  expect(await give(ana, 'team', 'manage')).toBe(400)
  expect(await give(ana, 'team', 'read')).toBe(204)
  expect([await status(bia.headers, 'GET', cells), (await write(bia.headers)).status, await status(bot.headers, 'GET', cells)]).toEqual([200, 403, 404])
  // The higher of the two counts.
  await give(ana, bia.id, 'edit'); expect((await write(bia.headers)).status).toBe(204)
  await give(ana, 'team', 'edit'); await give(ana, bia.id, 'read'); expect((await write(bia.headers)).status).toBe(204)
})

it('makes whoever creates a workbook its manager, and an agent only its editor', async () => {
  const ana = await team(), bia = await member(ana, 'Bia', null), caio = await member(ana, 'Caio', null), bot = await agent(ana, 'Sales', null)
  const { id: hers } = await (await call('POST', '/api/books', { name: 'Hers' }, bia.headers)).json()
  const { id: its } = await (await call('POST', '/api/books', { name: 'Its' }, bot.headers)).json()
  expect([await list(bia.headers), await list(caio.headers), await list(bot.headers)]).toMatchObject([[{ id: hers, role: 'manage' }], [], [{ id: its, role: 'edit' }]])
  const access = await (await call('GET', `/api/books/${hers}/access`, undefined, bia.headers)).json() as AccessState
  expect(access).toEqual({ link: null, team: null, accounts: expect.arrayContaining([{ id: caio.id, name: 'Caio', kind: 'person', admin: false, role: null }, { id: bia.id, name: 'Bia', kind: 'person', admin: false, role: 'manage' }]) })
  const share = (account: number, role: string) => call('PUT', `/api/books/${hers}/access`, { account, role }, bia.headers).then(r => r.status)
  expect(await share(caio.id, 'edit')).toBe(204); expect(await list(caio.headers)).toMatchObject([{ id: hers }])
  expect(await share(bot.id, 'manage')).toBe(400); expect(await share(bot.id, 'read')).toBe(204); expect(await share(999, 'read')).toBe(404)
  const form = new FormData(); form.append('file', new Blob(['a,b']), 'x.csv')
  const made = await (await fetch(`${(await import('./team-kit.ts')).base}/api/import`, { method: 'POST', body: form, headers: bia.headers })).json()
  expect(await list(bia.headers)).toHaveLength(2); expect(made.id).toBeGreaterThan(its)
})

it('closes what is open at once when access ends', async () => {
  const ana = await team(), bia = await member(ana), caio = await member(ana, 'Caio')
  const hers = await watch(bia.headers), his = await watch(caio.headers), mine = await watch(ana)
  await give(ana, bia.id, 'read')
  await status(ana, 'GET', cells); expect(hers.closed).toBe(false)
  await give(ana, bia.id, null); await call('DELETE', `/api/accounts/${caio.id}`, undefined, ana)
  await expect.poll(() => [hers.closed, his.closed, mine.closed], { timeout: 2000 }).toEqual([true, true, false])
  expect(await status(bia.headers, 'GET', '/events')).toBe(404)
  // Who comes back starts without access.
  const { invite } = await (await call('POST', `/api/accounts/${caio.id}/renew`, {}, ana)).json()
  expect(await list(cookieOf(await accept(invite)))).toEqual([])
})

it('forgets the access of a deleted workbook, even if its number is used again', async () => {
  const ana = await team(), bia = await member(ana)
  await status(ana, 'DELETE')
  expect((await (await call('POST', '/api/books', { name: 'Other' }, ana)).json()).id).toBe(id)
  expect(await list(bia.headers)).toEqual([])
})

it('writes down who came in, opened, exported and changed access', async () => {
  const ana = await team(), bia = await member(ana, 'Bia', null)
  await signIn('Bia'); await signIn('bia', 'wrong wrong wrong'); await signIn(PASSWORD, 'typed in the wrong box')
  await give(ana, bia.id, 'read')
  await status(bia.headers, 'GET', cells); await status(bia.headers, 'GET', cells); await status(bia.headers, 'GET', '/export?format=csv')
  await write(bia.headers, 'refused'); await write(ana, 'cell-content')
  await status(ana, 'PATCH', '', { name: 'Budget' }); await give(ana, bia.id, null); await call('DELETE', `/api/accounts/${bia.id}`, undefined, ana); await status(ana, 'DELETE')
  const all = await log(ana)
  expect(what(all)).toEqual([
    ['account-added', null, 'Ana'], ['team-on', null, null], ['joined', 'Ana', null], ['account-added', 'Ana', 'Bia'], ['joined', 'Bia', null],
    ['signed-in', 'Bia', null], ['sign-in-failed', 'Bia', null], ['sign-in-failed', null, null],
    ['access', 'Ana', 'Bia'], ['opened', 'Bia', null], ['exported', 'Bia', null], ['opened', 'Ana', null],
    ['renamed', 'Ana', 'Test'], ['access', 'Ana', 'Bia'], ['account-cancelled', 'Ana', 'Bia'], ['deleted', 'Ana', null],
  ])
  expect(all.find(e => e.event === 'exported')).toMatchObject({ book: { id, name: 'Test' }, at: expect.any(Number) })
  expect(all.filter(e => e.event === 'access').map(e => e.role)).toEqual([null, 'read'])
  expect(JSON.stringify(all)).not.toMatch(/correct horse|typed in|cell-content|refused/)
  expect(all.find(e => e.event === 'sign-in-failed')?.address).toMatch(/127\.0\.0\.1/)
  const page = await log(ana, `?before=${all[2]!.id}&limit=2`); expect(page).toEqual(all.slice(3, 5))
  expect((await call('GET', '/api/log', undefined, bia.headers)).status).toBe(401)
})

it('writes down a key that does not work, without filling the log', async () => {
  const ana = await team(), bad = { authorization: 'Bearer ink_wrong' }
  for (let i = 0; i < 5; i++) await call('GET', '/api/books', undefined, bad)
  const all = await log(ana)
  expect(all.filter(e => e.event === 'key-failed')).toHaveLength(1); expect(JSON.stringify(all)).not.toContain('ink_wrong')
  expect((await call('GET', '/api/log', undefined, (await member(ana)).headers)).status).toBe(403)
})

it('writes an opening again after an hour, and keeps the log for a year', async () => {
  const ana = await team()
  const openings = async () => (await log(ana)).filter(e => e.event === 'opened').length
  await status(ana, 'GET', cells)
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61 * 60_000 })
  await status(ana, 'GET', cells); expect(await openings()).toBe(2)
  vi.setSystemTime(Date.now() + 366 * 86_400_000)
  ctx.accounts.turnOff(); ctx.accounts.turnOn()
  const back = cookieOf(await signIn('Ana'))
  expect(what(await log(back))).toEqual([['team-off', null, null], ['team-on', null, null], ['signed-in', 'Ana', null]])
})

it('leaves workbooks open to all in personal mode, with no log', async () => {
  const ana = await team(); await member(ana, 'Bia', null); ctx.accounts.turnOff()
  expect(await list({})).toEqual([{ id, name: 'Test', updatedAt: expect.any(Number) }])
  expect(await status({}, 'GET', cells)).toBe(200); expect(await status({}, 'GET', '/access')).toBe(404); expect((await call('GET', '/api/log')).status).toBe(404)
  await add({}, { name: 'Eva', kind: 'person' }); expect(ctx.accounts.list()).toHaveLength(2)
})

it('tells an open page its role, and when it changes', async () => {
  const ana = await team(), bia = await member(ana), hers = await watch(bia.headers), mine = await watch(ana)
  const roles = (w: typeof hers) => w.events.flatMap(e => (e.type === 'role' ? [e.role] : []))
  expect([roles(hers), roles(mine)]).toEqual([['edit'], ['manage']])
  await give(ana, bia.id, 'read'); await expect.poll(() => roles(hers)).toEqual(['edit', 'read'])
  ctx.accounts.turnOff(); expect(roles(await watch({}))).toEqual([])
})

it('refuses other computers without HTTPS in team mode', async () => {
  const from = (remoteAddress: string, headers: Headers = {}) => ctx.app.inject({ url: '/api/session', remoteAddress, headers: { host: 'localhost', ...headers } }).then(r => r.statusCode)
  expect(await from('192.168.0.9')).toBe(200)
  await team()
  expect(await from('192.168.0.9')).toBe(403); expect(await from('127.0.0.1')).toBe(200)
  // A proxy on this computer says how each one came.
  expect(await from('127.0.0.1', { 'x-forwarded-proto': 'http', 'x-forwarded-for': '192.168.0.9' })).toBe(403)
  // One that says nothing about it does not count as encrypted.
  expect(await from('127.0.0.1', { 'x-forwarded-for': '192.168.0.9' })).toBe(403)
  const named = await buildApp(join(dir, 'named'), ['sheets.example.com']); named.accounts.turnOn('Ana')
  const at = (headers: Headers) => named.app.inject({ url: '/api/session', headers: { host: 'sheets.example.com', ...headers } }).then(r => r.statusCode)
  expect([await at({}), await at({ 'x-forwarded-proto': 'https' })]).toEqual([403, 200]); await named.app.close()
  expect(await from('127.0.0.1', { 'x-forwarded-proto': 'https', 'x-forwarded-for': '192.168.0.9' })).toBe(200)
})
