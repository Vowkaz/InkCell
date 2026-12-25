import Database from 'better-sqlite3'
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { get, request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildApp } from '../server/app.ts'
import type { Account, ServerEvent, ShareState } from '../shared/types.ts'

let dir: string, ctx: Awaited<ReturnType<typeof buildApp>>, id: number, base: string
const PASSWORD = 'correct horse battery'
const call = (method: string, url: string, body?: object, headers: Record<string, string> = {}, at = base) => fetch(at + url, {
  method, redirect: 'manual', headers: { ...(body && { 'content-type': 'application/json' }), ...headers }, ...(body && { body: JSON.stringify(body) }) })
const cookieOf = (res: Response) => ({ cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' })
const accept = (code: string, password = PASSWORD) => call('POST', '/api/invite', { code, password })
const signIn = (name: string, password = PASSWORD, headers = {}) => call('POST', '/api/session', { name, password }, headers)
const write = (headers: Record<string, string>, text = '1') => call('PUT', `/api/books/${id}/cell`, { tab: 'Sheet1', r: 0, c: 0, text }, headers)
const revisions = () => ctx.books.state(id).revisions

/** Turns team mode on, with Ana as administrator. */
async function team() { return cookieOf(await accept(ctx.accounts.turnOn('Ana')!.invite)) }
async function add(admin: Record<string, string>, body: object) { return await (await call('POST', '/api/accounts', body, admin)).json() as { id: number; invite: string; key: string } }
async function member(admin: Record<string, string>, name = 'Bia') {
  const made = await add(admin, { name, kind: 'person' })
  return { id: made.id, headers: cookieOf(await accept(made.invite)) }
}
async function agent(admin: Record<string, string>, name = 'Sales') {
  const made = await add(admin, { name, kind: 'agent' })
  return { ...made, headers: { authorization: `Bearer ${made.key}` } }
}

const open: { close: () => void }[] = []
function watch(headers: Record<string, string>, query: Record<string, string> = {}, at = base) {
  return new Promise<{ events: ServerEvent[]; closed: boolean }>((done, fail) => {
    const req = get(`${at}/api/books/${id}/events?${new URLSearchParams(query)}`, { headers, agent: false }, res => {
      if (res.statusCode !== 200) { res.resume(); return fail(new Error(`${res.statusCode}`)) }
      const w = { events: [] as ServerEvent[], closed: false }
      let text = ''
      res.setEncoding('utf8').on('data', d => {
        const parts = (text += d).split('\n\n')
        text = parts.pop()!
        for (const p of parts) if (p.startsWith('data: ')) w.events.push(JSON.parse(p.slice(6)))
        if (w.events.some(e => e.type === 'people')) done(w)
      }).on('close', () => { w.closed = true }).on('error', () => {})
    })
    open.push({ close: () => req.destroy() })
    req.on('error', fail)
  })
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'inkcell-team-'))
  process.env.INKCELL_CLAUDE_BIN = resolve('test/fake-claude.mjs')
  ctx = await buildApp(dir)
  await ctx.app.listen({ host: '127.0.0.1', port: 0 })
  base = `http://127.0.0.1:${(ctx.app.server.address() as AddressInfo).port}`
  id = (await (await call('POST', '/api/books', { name: 'Test' })).json()).id
})
afterEach(async () => { vi.useRealTimers(); open.splice(0).forEach(w => w.close()); await ctx.app.close(); rmSync(dir, { recursive: true, force: true }) })

it('changes nothing while team mode is off, and no account can be prepared', async () => {
  expect(await (await call('GET', '/api/session')).json()).toEqual({ team: false, account: null })
  expect((await call('GET', '/api/books')).status).toBe(200)
  for (const [method, url, body] of [['POST', '/api/session', { name: 'Ana', password: PASSWORD }], ['POST', '/api/invite', { code: 'x'.repeat(43), password: PASSWORD }],
    ['GET', '/api/accounts'], ['POST', '/api/accounts', { name: 'Eva', kind: 'person', admin: true }], ['DELETE', '/api/accounts/1'], ['POST', '/api/accounts/1/renew', {}],
    ['PUT', '/api/session/password', { old: PASSWORD, password: PASSWORD }]] as [string, string, object?][]) expect((await call(method, url, body)).status, `${method} ${url}`).toBe(404)
  expect(ctx.accounts.list()).toEqual([])
})

it('asks who it is on every route, also on this computer', async () => {
  await team()
  const free = ['GET /api/session', 'POST /api/session', 'POST /api/invite']
  const routes = ctx.routes.filter(r => r.includes(' /api/') && !free.includes(r))
  expect(routes.length).toBeGreaterThan(35)
  for (const r of routes) {
    const [method, url] = r.split(' ') as [string, string]
    for (const headers of [{}, { cookie: 'inkcell_session=nope' }, { authorization: 'Bearer nope' }, { 'x-inkcell-agent': 'Ana' }] as Record<string, string>[]) {
      expect((await call(method, url.replace(':id', `${id}`), undefined, headers)).status, r).toBe(401)
    }
  }
  expect(await (await call('GET', '/api/session')).json()).toEqual({ team: true, account: null })
})

it('leaves to administrators whatever is not on the list of the others', async () => {
  const ana = await team(), bia = await member(ana), bot = await agent(ana)
  const closed: [string, string, object?][] = [
    ['DELETE', `/api/books/${id}`], ['POST', `/api/books/${id}/messages`, { text: 'x' }], ['POST', `/api/books/${id}/pdfs`, {}], ['POST', '/api/pdfs', {}],
    ['POST', `/api/books/${id}/continue`, {}], ['POST', `/api/books/${id}/cancel`, {}], ['POST', '/api/login', {}], ['POST', '/api/login/code', { code: 'x' }], ['DELETE', '/api/login'], ['POST', '/api/login/out', {}],
    ['GET', '/api/share'], ['POST', '/api/share', {}], ['GET', '/api/accounts'], ['POST', '/api/accounts', { name: 'Eva', kind: 'person', admin: true }], ['DELETE', `/api/accounts/${bia.id}`], ['POST', `/api/accounts/${bia.id}/renew`, {}],
  ]
  for (const who of [bia, bot]) {
    for (const [method, url, body] of closed) expect((await call(method, url, body, who.headers)).status, `${method} ${url}`).toBe(403)
    expect((await call('GET', '/api/books', undefined, who.headers)).status).toBe(200)
    expect((await write(who.headers)).status).toBe(204)
    expect(await (await call('GET', '/api/login', undefined, who.headers)).json()).toEqual({ status: 'ready', local: false, guest: true, signIn: 'none' })
  }
  expect((await call('POST', `/api/books/${id}/messages`, { text: 'hi' }, ana)).status).toBe(202)
  await ctx.books.settled(id)
  expect(ctx.books.state(id).messages[0]!.author).toMatchObject({ name: 'Ana' })
})

it('takes the author from the account, whatever the request claims', async () => {
  const ana = await team(), bia = await member(ana), bot = await agent(ana)
  const tab = 'a'.repeat(32), w = await watch(ana, { tab, key: 'k'.repeat(32), name: 'Boss' })
  const you = w.events.find(e => e.type === 'you')!
  expect(w.events.findLast(e => e.type === 'people')).toMatchObject({ people: [{ name: 'Ana' }] })
  await write({ ...bia.headers, 'x-inkcell-tab': tab, 'x-inkcell-agent': 'Ana' })
  await write({ ...bot.headers, ...ana, 'x-inkcell-agent': 'Ana' }, '2')
  await write(ana, '3')
  expect(revisions().slice(1).map(r => r.author)).toEqual([{ id: expect.any(String), name: 'Bia' }, { id: expect.any(String), name: 'Sales', agent: true }, { id: you.id, name: 'Ana' }])
  await call('POST', `/api/books/${id}/presence`, { name: 'Bia took it' }, { ...bia.headers, 'x-inkcell-tab': tab })
  await call('POST', `/api/books/${id}/presence`, { name: 'Boss', at: { tab: 'Sheet1', range: { r1: 1, c1: 1, r2: 1, c2: 1 } } }, { ...ana, 'x-inkcell-tab': tab })
  await expect.poll(() => w.events.findLast(e => e.type === 'people')).toMatchObject({ people: expect.arrayContaining([expect.objectContaining({ name: 'Ana', at: expect.anything() })]) })
  expect(JSON.stringify(w.events)).not.toMatch(/Boss|took it/)
})

it('takes an invitation once, and not after it expires', async () => {
  const ana = await team()
  const { invite } = await add(ana, { name: 'Bia', kind: 'person' })
  expect((await accept(invite, 'short')).status).toBe(400)
  const both = await Promise.all([accept(invite), accept(invite, 'another long password')])
  expect(both.map(r => r.status).sort()).toEqual([200, 404])
  expect((await accept(invite)).status).toBe(404)
  const late = await add(ana, { name: 'Caio', kind: 'person' })
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 73 * 3_600_000 })
  expect((await accept(late.invite)).status).toBe(404)
  expect((await signIn('Caio')).status).toBe(401)
})

it('signs in and out, and changing the password ends the other sessions', async () => {
  const first = await team()
  const res = await signIn(' ANA ')
  expect(res.status).toBe(200); expect(await res.json()).toMatchObject({ team: true, account: { name: 'Ana', admin: true } })
  expect(res.headers.get('set-cookie')).toMatch(/; HttpOnly; SameSite=Strict/); expect(res.headers.get('set-cookie')).not.toContain('Secure')
  const second = cookieOf(res), books = (h: Record<string, string>) => call('GET', '/api/books', undefined, h).then(r => r.status)
  expect((await call('PUT', '/api/session/password', { old: 'wrong wrong wrong', password: 'a brand new password' }, second)).status).toBe(403)
  expect((await call('PUT', '/api/session/password', { old: PASSWORD, password: 'a brand new password' }, second)).status).toBe(204)
  expect([await books(first), await books(second)]).toEqual([401, 200])
  expect((await signIn('Ana')).status).toBe(401)
  expect((await call('DELETE', '/api/session', undefined, second)).status).toBe(204)
  expect(await books(second)).toBe(401)
  const third = cookieOf(await signIn('Ana', 'a brand new password'))
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 31 * 86_400_000 })
  expect(await books(third)).toBe(401)
})

it('marks the cookie as secure when the page came encrypted', async () => {
  await team()
  const { host } = new URL(base)
  expect((await signIn('Ana', PASSWORD, { origin: `https://${host}` })).headers.get('set-cookie')).toMatch(/; Secure/)
})

it('stops guessing, also when the guesses come at once, and says the same for names that do not exist', async () => {
  const ana = await team()
  for (const name of ['Ana', 'Nobody']) {
    const all = await Promise.all(Array.from({ length: 14 }, () => signIn(name, 'wrong wrong wrong')))
    expect(all.map(r => r.status).sort(), name).toEqual([...Array(10).fill(401), ...Array(4).fill(429)])
  }
  expect((await signIn('Ana')).status).toBe(429)
  expect((await call('GET', '/api/books', undefined, ana)).status).toBe(200)
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 16 * 60_000 })
  expect((await signIn('Ana')).status).toBe(200)
})

it('cancels access at once, and a renewed key replaces the old one', async () => {
  const ana = await team(), bia = await member(ana), bot = await agent(ana)
  const w = await watch(bia.headers), seen = w.events.length
  expect((await call('DELETE', `/api/accounts/${bia.id}`, undefined, ana)).status).toBe(204)
  await write(ana, 'secret')
  await expect.poll(() => w.closed).toBe(true)
  expect(w.events).toHaveLength(seen)
  expect((await write(bia.headers)).status).toBe(401); expect((await signIn('Bia')).status).toBe(401)
  const { key } = await (await call('POST', `/api/accounts/${bot.id}/renew`, {}, ana)).json()
  expect((await write(bot.headers)).status).toBe(401); expect((await write({ authorization: `Bearer ${key}` })).status).toBe(204)
  const { invite } = await (await call('POST', `/api/accounts/${bia.id}/renew`, {}, ana)).json()
  expect((await accept(invite)).status).toBe(200)
})

/** A change whose body only arrives when told, as a slow upload does. */
async function held(headers: Record<string, string>, during: () => Promise<unknown>, method = 'PUT', path = `/api/books/${id}/cell`, body = JSON.stringify({ tab: 'Sheet1', r: 0, c: 0, text: 'late' })) {
  const res = new Promise<number>((done, fail) => {
    const req = request(base + path, { method, agent: false, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...headers } }, r => { r.resume(); done(r.statusCode!) })
    req.on('error', fail)
    req.write(body.slice(0, 5))
    void new Promise(r => setTimeout(r, 100)).then(during).then(() => req.end(body.slice(5)), fail)
  })
  return res
}

it('refuses what was still arriving when access ended or the mode changed', async () => {
  const ana = await team(), bia = await member(ana), bot = await agent(ana)
  const cancel = (who: number) => () => call('DELETE', `/api/accounts/${who}`, undefined, ana)
  expect(await held(bia.headers, cancel(bia.id))).toBe(401)
  const form = '--x\r\nContent-Disposition: form-data; name="file"; filename="a.csv"\r\n\r\na,b\r\n--x--\r\n'
  expect(await held({ ...bot.headers, 'content-type': 'multipart/form-data; boundary=x' }, cancel(bot.id), 'POST', '/api/import', form)).toBe(401)
  ctx.accounts.turnOff()
  expect(await held({ 'x-inkcell-agent': 'Boss' }, async () => { ctx.accounts.turnOn() })).toBe(401)
  expect(revisions()).toHaveLength(1); expect(ctx.books.store.books()).toHaveLength(1)
})

it('stops what a cancelled administrator had asked Claude', async () => {
  const ana = await team(), eva = await add(ana, { name: 'Eva', kind: 'person', admin: true }), her = cookieOf(await accept(eva.invite))
  await call('POST', `/api/books/${id}/messages`, { text: 'hi' }, her)
  await call('DELETE', `/api/accounts/${eva.id}`, undefined, ana)
  await ctx.books.settled(id)
  expect(ctx.books.state(id).messages.at(-1)).toMatchObject({ status: 'cancelled' })
})

it('does not bring an old shared link back when team mode ends', async () => {
  const s = await (await call('POST', '/api/share')).json() as ShareState & { on: true }, door = `http://127.0.0.1:${s.port}`
  const guest = cookieOf(await call('GET', `/join/${s.key}`, undefined, {}, door))
  ctx.accounts.turnOn('Ana'); ctx.accounts.turnOff()
  expect((await call('GET', '/api/books', undefined, guest, door)).status).toBe(403)
  expect((await call('GET', `/join/${s.key}`, undefined, {}, door)).status).toBe(403)
  expect(await (await call('GET', '/api/share')).json()).toEqual({ on: false })
  const now = await (await call('POST', '/api/share')).json() as ShareState & { on: true }
  expect((await call('GET', `/join/${now.key}`, undefined, {}, `http://127.0.0.1:${now.port}`)).status).toBe(303)
})

it('does not let guesses from one address keep someone out at another', async () => {
  await team()
  const from = (address: string, password: string, name = 'Ana') => ctx.accounts.signIn(name, password, address).then(() => 200, e => e.status)
  await Promise.all(Array.from({ length: 10 }, () => from('10.0.0.1', 'wrong wrong wrong')))
  expect(await from('10.0.0.1', PASSWORD)).toBe(429); expect(await from('10.0.0.2', PASSWORD)).toBe(200)
  // One address, many names.
  const many = await Promise.all(Array.from({ length: 32 }, (_, i) => from('10.0.0.3', 'wrong wrong wrong', `n${i}`)))
  expect(many.filter(s => s === 429)).toHaveLength(2)
}, 20_000)

it('only believes the address of a proxy when told that there is one', async () => {
  await team()
  const all = await Promise.all(Array.from({ length: 12 }, (_, i) => signIn('Ana', 'wrong wrong wrong', { 'x-forwarded-for': `10.0.0.${i}` })))
  expect(all.filter(r => r.status === 429)).toHaveLength(2)
})

it('forgets a first administrator typed wrong', async () => {
  const wrong = ctx.accounts.turnOn('Anna')!.invite
  await team()
  expect((await accept(wrong)).status).toBe(404)
  expect(ctx.accounts.list()).toMatchObject([{ name: 'Anna', admin: false }, { name: 'Ana', admin: true }])
})

it('keeps one administrator, and one account for each name', async () => {
  const ana = await team()
  const list = await (await call('GET', '/api/accounts', undefined, ana)).json() as Account[]
  expect((await call('DELETE', `/api/accounts/${list[0]!.id}`, undefined, ana)).status).toBe(409)
  // Invited, but not in yet.
  await add(ana, { name: 'Eva', kind: 'person', admin: true })
  expect((await call('DELETE', `/api/accounts/${list[0]!.id}`, undefined, ana)).status).toBe(409)
  expect((await call('POST', '/api/accounts', { name: 'aNA', kind: 'agent' }, ana)).status).toBe(409)
  expect((await call('POST', '/api/accounts', { name: ' \u200b ', kind: 'agent' }, ana)).status).toBe(400)
  expect((await call('POST', '/api/accounts', { name: 'Robot', kind: 'agent', admin: true }, ana)).status).toBe(400)
  expect((await call('DELETE', '/api/accounts/999', undefined, ana)).status).toBe(404)
})

it('keeps no password, code or key in the database', async () => {
  const ana = await team(), bot = await agent(ana), late = await add(ana, { name: 'Bia', kind: 'person' })
  const db = new Database(join(dir, 'inkcell.db'), { readonly: true })
  const all = JSON.stringify(['accounts', 'invites', 'sessions'].map(t => db.prepare(`SELECT * FROM ${t}`).all()))
  db.close()
  for (const secret of [PASSWORD, bot.key, late.invite, ana.cookie!.split('=')[1]!]) expect(all).not.toContain(secret)
  expect(await (await call('GET', '/api/accounts', undefined, ana)).text()).not.toMatch(/scrypt|secret/)
})

it('closes the shared link and whoever was in when team mode starts', async () => {
  const s = await (await call('POST', '/api/share')).json() as ShareState & { on: true }, door = `http://127.0.0.1:${s.port}`
  const guest = cookieOf(await call('GET', `/join/${s.key}`, undefined, {}, door))
  const inside = await watch(guest, {}, door), here = await watch({})
  const ana = await team()
  await write(ana)
  await expect.poll(() => [inside.closed, here.closed]).toEqual([true, true])
  expect((await call('GET', '/api/books', undefined, guest, door)).status).toBe(403)
  expect((await call('GET', '/api/books', undefined, ana, door)).status).toBe(403)
  expect((await call('POST', '/api/share', undefined, ana)).status).toBe(403)
})

it('is turned on and off by a command on the computer', async () => {
  const run = async (...args: string[]) => (await promisify(execFile)(process.execPath, ['--import', 'tsx', 'server/team.ts', ...args], { env: { ...process.env, INKCELL_DATA: dir } })).stdout
  const code = (out: string) => /^ {2}(\S{43})$/m.exec(out)![1]!
  await expect(run('on')).rejects.toThrow(/name/)
  const first = code(await run('on', 'Ana'))
  expect(statSync(join(dir, 'inkcell.db')).mode & 0o077).toBe(0)
  expect((await call('GET', '/api/books')).status).toBe(401)
  const ana = cookieOf(await accept(first))
  // For who forgot the password.
  const again = code(await run('invite', 'ana'))
  expect((await accept(again, 'a brand new password')).status).toBe(200)
  expect((await call('GET', '/api/books', undefined, ana)).status).toBe(401)
  await run('off')
  expect((await call('GET', '/api/books')).status).toBe(200)
  expect(await run('on')).not.toMatch(/^ {2}\S{43}$/m)
  expect((await signIn('Ana', 'a brand new password')).status).toBe(200)
}, 30_000)
