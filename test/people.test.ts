import Database from 'better-sqlite3'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { get } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildApp } from '../server/app.ts'
import { reachable } from '../server/share.ts'
import { Store } from '../server/store.ts'
import { Workbook } from '../server/workbook.ts'
import type { BookState, Person, ServerEvent, ShareState } from '../shared/types.ts'

let dir: string, ctx: Awaited<ReturnType<typeof buildApp>>, id: number, base: string
const tabs = { ana: 'a'.repeat(32), bia: 'b'.repeat(32), eva: 'e'.repeat(32) }
const call = (method: string, url: string, body?: object, headers: Record<string, string> = {}, at = base) => fetch(at + url, {
  method, redirect: 'manual', headers: { ...(body && { 'content-type': 'application/json' }), ...headers }, ...(body && { body: JSON.stringify(body) }) })
const as = (tab: string) => ({ 'x-inkcell-tab': tab })
const write = (text: string, tab?: string) => call('PUT', `/api/books/${id}/cell`, { tab: 'Sheet1', r: 0, c: 0, text }, tab ? as(tab) : {})
const revisions = () => ctx.books.state(id).revisions

interface Watching { events: ServerEvent[]; people: () => Person[]; you: () => Extract<ServerEvent, { type: 'you' }>; state: () => BookState; closed: boolean; close: () => void }
const open: Watching[] = []
/** Watches a workbook as a tab of a browser does. */
function watch(tab: string, name = '', key = tab, at = base, headers: Record<string, string> = {}): Promise<Watching> {
  return new Promise((done, fail) => {
    const req = get(`${at}/api/books/${id}/events?${new URLSearchParams({ tab, key, name })}`, { headers, agent: false }, res => {
      if (res.statusCode !== 200) { res.resume(); return fail(new Error(`${res.statusCode}`)) }
      const events: ServerEvent[] = []
      const last = <T extends ServerEvent['type']>(type: T) => events.findLast(e => e.type === type) as Extract<ServerEvent, { type: T }>
      const w: Watching = { events, people: () => last('people')?.people ?? [], you: () => last('you'), state: () => last('state').state, closed: false, close: () => req.destroy() }
      let text = ''
      res.setEncoding('utf8').on('data', d => {
        const parts = (text += d).split('\n\n')
        text = parts.pop()!
        for (const p of parts) if (p.startsWith('data: ')) events.push(JSON.parse(p.slice(6)))
        if (last('people')) done(w)
      }).on('close', () => { w.closed = true }).on('error', () => {})
      open.push(w)
    })
    req.on('error', fail)
  })
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'inkcell-people-'))
  process.env.INKCELL_CLAUDE_BIN = resolve('test/fake-claude.mjs')
  ctx = await buildApp(dir)
  await ctx.app.listen({ host: '127.0.0.1', port: 0 })
  base = `http://127.0.0.1:${(ctx.app.server.address() as AddressInfo).port}`
  id = (await (await call('POST', '/api/books', { name: 'Test' })).json()).id
})
afterEach(async () => { vi.useRealTimers(); open.splice(0).forEach(w => w.close()); await ctx.app.close(); rmSync(dir, { recursive: true, force: true }) })

it('shows who comes, where they are and who leaves', async () => {
  const ana = await watch(tabs.ana, 'Ana'), bia = await watch(tabs.bia)
  await expect.poll(() => ana.people().map(p => [p.n, p.name])).toEqual([[1, 'Ana'], [2, 'Guest 2']])
  expect([ana.you().n, bia.you().n]).toEqual([1, 2])
  const range = { r1: 1, c1: 1, r2: 3, c2: 2 }
  expect((await call('POST', `/api/books/${id}/presence`, { name: ' Bia\n ', at: { tab: 'Sheet1', range } }, as(tabs.bia))).status).toBe(204)
  await expect.poll(() => ana.people()[1]).toMatchObject({ name: 'Bia', at: { tab: 'Sheet1', range } })
  expect(JSON.stringify(ana.events)).not.toContain(tabs.bia)
  ana.close()
  await expect.poll(() => bia.people().map(p => p.n)).toEqual([2])
  const eva = await watch(tabs.eva); expect(eva.you().n).toBe(1)
})

it('keeps one person when a tab connects again, and does not show programs', async () => {
  const old = await watch(tabs.ana, 'Ana'), now = await watch(tabs.ana, 'Ana')
  old.close()
  await expect.poll(() => old.closed).toBe(true)
  await write('1')
  await expect.poll(() => now.state().revisions).toHaveLength(2)
  expect(now.people()).toHaveLength(1)
  const seen: ServerEvent[] = []; ctx.books.watch(id, e => seen.push(e))()
  expect(now.people()).toHaveLength(1); expect(seen.map(e => e.type)).toEqual(['state', 'people'])
})

it('lets go of a tab that went silent', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  const ana = await watch(tabs.ana), bia = await watch(tabs.bia)
  vi.advanceTimersByTime(80_000)
  await call('POST', `/api/books/${id}/presence`, { name: 'Bia' }, as(tabs.bia))
  vi.advanceTimersByTime(50_000)
  await expect.poll(() => ana.closed).toBe(true)
  await expect.poll(() => bia.people().map(p => p.name)).toEqual(['Bia'])
})

it('writes down who did what, and one browser is one person', async () => {
  const ana = await watch(tabs.ana, 'Ana', 'k'.repeat(32)), eva = await watch(tabs.eva, 'Ana', 'k'.repeat(32))
  expect(ana.you().id).toBe(eva.you().id)
  await write('1', tabs.ana); await write('2')
  expect(revisions().map(r => r.author)).toEqual([null, { id: ana.you().id, name: 'Ana' }, null])
  await call('POST', `/api/books/${id}/messages`, { text: 'hi' }, as(tabs.ana)); await ctx.books.settled(id)
  expect(ctx.books.state(id).messages[0]).toMatchObject({ role: 'user', author: { name: 'Ana' } })
})

it('does not undo what someone did while the person was deciding', async () => {
  await write('1'); const mine = revisions().at(-1)!.id
  await write('2')
  const back = (seen?: number) => call('POST', `/api/books/${id}/revert`, { revision: mine, seen })
  const refused = await back(mine)
  expect(refused.status).toBe(409); expect((await refused.json()).error).toMatch(/^Someone changed/)
  expect(revisions()).toHaveLength(3)
  expect((await back(revisions().at(-1)!.id)).status).toBe(204)
  expect((await back()).status).toBe(204)
})

it('tells who has a workbook open that it was deleted', async () => {
  const ana = await watch(tabs.ana)
  await call('DELETE', `/api/books/${id}`)
  await expect.poll(() => ana.events.at(-1)?.type).toBe('gone')
})

it('refuses bad secrets and places', async () => {
  await expect(watch('short')).rejects.toThrow('400')
  expect((await call('POST', `/api/books/${id}/presence`, { name: 'x' })).status).toBe(400)
  expect((await call('POST', `/api/books/${id}/presence`, { name: 'x', at: { tab: 'Sheet1', range: { r1: -1, c1: 0, r2: 0, c2: 0 } } }, as(tabs.ana))).status).toBe(400)
})

it('opens a database from before people had names', () => {
  const path = join(dir, 'old.db')
  const before = new Store(path); const book = before.createBook('Old', Workbook.empty(), 'Created'); before.addMessage(book, { role: 'user', text: 'x', status: 'ok', revisionId: null }); before.close()
  const db = new Database(path); db.exec('ALTER TABLE revisions DROP COLUMN author; ALTER TABLE messages DROP COLUMN author'); db.close()
  const now = new Store(path)
  expect(now.revisions(book)).toMatchObject([{ label: 'Created', author: null }]); expect(now.messages(book)).toMatchObject([{ text: 'x', author: null }])
  now.close()
})

it('shows an agent by its name, where it made a change, and then lets it go', async () => {
  // The clock still runs by itself, because the HTTP server uses it too.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
  const ana = await watch(tabs.ana, 'Ana')
  // `fetch` only takes Latin-1, so this is UTF-8 as curl sends it.
  const agent = { 'x-inkcell-agent': Buffer.from('Orçamento 予算').toString('latin1') }
  const edit = (r: number) => call('PUT', `/api/books/${id}/cell`, { tab: 'Sheet1', r, c: 1, text: '5' }, agent)
  expect((await edit(3)).status).toBe(204)
  const place = (r: number) => ({ n: 2, name: 'Orçamento 予算', agent: true, at: { tab: 'Sheet1', range: { r1: r, c1: 1, r2: r, c2: 1 } } })
  await vi.waitFor(() => expect(ana.people()[1]).toMatchObject(place(3)))
  expect(revisions().at(-1)!.author).toEqual(ctx.books.agent('Orçamento 予算'))
  vi.advanceTimersByTime(40_000); await edit(4); vi.advanceTimersByTime(40_000)
  await vi.waitFor(() => expect(ana.people()[1]).toMatchObject(place(4)))
  vi.advanceTimersByTime(30_000)
  await vi.waitFor(() => expect(ana.people()).toHaveLength(1))
})

it('takes the tab over a claimed agent name, and an agent never counts as a person', async () => {
  const ana = await watch(tabs.ana, 'Ana')
  await call('PUT', `/api/books/${id}/cell`, { tab: 'Sheet1', r: 0, c: 0, text: '1' }, { ...as(tabs.ana), 'x-inkcell-agent': 'Sales' })
  expect(revisions().at(-1)!.author).toEqual({ id: ana.you().id, name: 'Ana' })
  await call('PUT', `/api/books/${id}/cell`, { tab: 'Sheet1', r: 0, c: 0, text: '2' }, { 'x-inkcell-agent': 'Ana' })
  expect(revisions().at(-1)!.author).toMatchObject({ name: 'Ana', agent: true }); expect(revisions().at(-1)!.author!.id).not.toBe(ana.you().id)
  await call('PUT', `/api/books/${id}/cell`, { tab: 'Sheet1', r: 0, c: 0, text: '3' }, { 'x-inkcell-agent': '  ' })
  expect(revisions().at(-1)!.author).toBeNull()
  await call('POST', `/api/books/${id}/messages`, { text: 'hi' }, { 'x-inkcell-agent': 'Sales' }); await ctx.books.settled(id)
  expect(ctx.books.state(id).messages[0]!.author).toMatchObject({ name: 'Sales', agent: true })
})

const share = async (method = 'POST') => { const s = await (await call(method, '/api/share')).json() as ShareState; return s.on ? { ...s, door: `http://127.0.0.1:${s.port}` } : null }
const join_ = async (s: { door: string; key: string }) => { const res = await call('GET', `/join/${s.key}`, undefined, {}, s.door); return { res, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' } }

it('is closed until shared, and then only opens with the key', async () => {
  expect(await share('GET')).toBeNull()
  const s = (await share())!
  expect((await share())!.key).toBe(s.key)
  for (const url of ['/', '/api/books', '/api/login', `/api/books/${id}/events`, '/api/nothing']) expect((await call('GET', url, undefined, {}, s.door)).status, url).toBe(401)
  expect((await call('GET', '/api/books', undefined, { cookie: 'inkcell_guest=nope' }, s.door)).status).toBe(401)
  expect((await call('GET', `/join/${s.key}x`, undefined, {}, s.door)).status).toBe(404)
  expect((await call('GET', `/join/${s.key}`)).status).toBe(404)
  const { res, cookie } = await join_(s)
  expect(res.status).toBe(303); expect(res.headers.get('location')).toBe('/'); expect(res.headers.get('set-cookie')).toMatch(/HttpOnly; SameSite=Lax/)
  expect(cookie).not.toContain(s.key)
  expect((await call('GET', '/api/books', undefined, { cookie }, s.door)).status).toBe(200)
  expect((await call('GET', '/api/books', undefined, { cookie, origin: 'http://evil.com' }, s.door)).status).toBe(403)
  const rebound = await new Promise(done => get(`${s.door}/api/books`, { headers: { cookie, host: `evil.com:${s.port}` } }, r => { r.resume(); done(r.statusCode) }))
  expect(rebound).toBe(403)
})

it('lets a guest edit, but not delete or touch the sharing', async () => {
  const s = (await share())!, { cookie } = await join_(s)
  const guest = (method: string, url: string, body?: object) => call(method, url, body, { cookie, ...as(tabs.eva) }, s.door)
  const eva = await watch(tabs.eva, 'Eva', tabs.eva, s.door, { cookie }), ana = await watch(tabs.ana, 'Ana')
  await expect.poll(() => eva.people()).toHaveLength(2)
  expect((await guest('PUT', `/api/books/${id}/cell`, { tab: 'Sheet1', r: 0, c: 0, text: '7' })).status).toBe(204)
  await expect.poll(() => ana.state().revisions.at(-1)?.author?.name).toBe('Eva')
  expect((await guest('POST', `/api/books/${id}/revert`, { revision: revisions().at(-1)!.id })).status).toBe(204)
  expect((await guest('POST', '/api/books', { name: 'New' })).status).toBe(200)
  expect(await (await guest('GET', '/api/login')).json()).toEqual({ status: 'signed-out', local: false, guest: true, own: true, signIn: 'none' })
  const closed: [string, string, object?][] = [
    ['DELETE', `/api/books/${id}`],
    ['GET', '/api/share'], ['POST', '/api/share', {}], ['PUT', '/api/share', {}], ['DELETE', '/api/share'],
  ]
  for (const [method, url, body] of closed) expect((await guest(method, url, body)).status, `${method} ${url}`).toBe(403)
  expect(ctx.books.state(id).messages).toHaveLength(0)
})

it('sends guests away with a new link, and when sharing stops', async () => {
  const s = (await share())!, { cookie } = await join_(s)
  const eva = await watch(tabs.eva, '', tabs.eva, s.door, { cookie }), ana = await watch(tabs.ana)
  const now = (await share('PUT'))!
  expect(now.key).not.toBe(s.key); expect(now.port).toBe(s.port)
  await expect.poll(() => eva.closed).toBe(true)
  await expect.poll(() => ana.people()).toHaveLength(1)
  expect(ana.closed).toBe(false)
  expect((await call('GET', '/api/books', undefined, { cookie }, s.door)).status).toBe(401)
  expect((await join_(s)).res.status).toBe(404); expect((await join_(now)).res.status).toBe(303)
  expect(await share('DELETE')).toBeNull()
  await expect(call('GET', '/', undefined, {}, s.door)).rejects.toThrow()
})

/** Closes the app and opens it again on the same data. */
async function restart() {
  open.splice(0).forEach(w => w.close())
  await ctx.app.close()
  ctx = await buildApp(dir)
  await ctx.app.listen({ host: '127.0.0.1', port: 0 })
  base = `http://127.0.0.1:${(ctx.app.server.address() as AddressInfo).port}`
}

it('keeps sharing with the same link after a restart, and guests stay in', async () => {
  await share()
  const s = (await share('PUT'))!, { cookie } = await join_(s)
  for (let i = 0; i < 2; i++) {
    await restart()
    await expect.poll(() => share('GET')).toMatchObject({ key: s.key, port: s.port })
    expect((await call('GET', '/api/books', undefined, { cookie }, s.door)).status).toBe(200)
    expect((await join_(s)).res.status).toBe(303)
  }
})

it('does not share after a restart if the owner never did or stopped', async () => {
  await restart()
  expect(await share('GET')).toBeNull()
  const s = (await share())!
  await share('DELETE')
  await restart()
  expect(await share('GET')).toBeNull()
  expect((await share())!.key).not.toBe(s.key)
})

it('does not bring the link back if team mode changed while the app was closed', async () => {
  await share()
  open.splice(0).forEach(w => w.close())
  await ctx.app.close()
  const store = new Store(join(dir, 'inkcell.db'))
  store.accounts.turnOn('Ana'); store.accounts.turnOff(); store.close()
  ctx = await buildApp(dir)
  await ctx.app.listen({ host: '127.0.0.1', port: 0 })
  base = `http://127.0.0.1:${(ctx.app.server.address() as AddressInfo).port}`
  expect(await share('GET')).toBeNull()
})

/** A guest with a name for the tab, and what Claude will answer. */
async function guest(s: { door: string; key: string }, tab: string) {
  const { cookie } = await join_(s)
  return { cookie, call: (method: string, url: string, body?: object) => call(method, url, body, { cookie, ...as(tab) }, s.door), watch: () => watch(tab, '', tab, s.door, { cookie }) }
}
const script = (v: number) => `\`\`\`js\nsheet('Sheet1').set('A1', [[${v}]])\n\`\`\``
function answers(...replies: unknown[]) {
  process.env.FAKE_LOG = join(dir, 'log'); process.env.FAKE_REPLIES = join(dir, 'replies')
  writeFileSync(join(dir, 'replies'), JSON.stringify(replies))
}
const calls = () => readFileSync(join(dir, 'log'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { home?: string })
const request = { text: 'Private wish', model: 'sonnet', web: false }

it('lets each guest ask with their own account, in their own conversation', async () => {
  answers('Hi Eva', 'Hi owner')
  const s = (await share())!, eva = await guest(s, tabs.eva), bia = await guest(s, tabs.bia)
  expect(await (await eva.call('GET', '/api/login')).json()).toEqual({ status: 'signed-out', local: false, guest: true, own: true, signIn: 'none' })
  // Without an account of their own, the owner's is not used.
  expect((await eva.call('POST', `/api/books/${id}/messages`, request)).status).toBe(202)
  await ctx.books.settled(id)
  expect(existsSync(join(dir, 'log'))).toBe(false)
  const ana = await watch(tabs.ana, 'Ana'), evas = await eva.watch(), bias = await bia.watch()
  expect(evas.state().messages.at(-1)).toMatchObject({ status: 'error', text: expect.stringContaining('signed out') })

  await eva.call('POST', '/api/login', {})
  expect((await eva.call('POST', '/api/login/code', { code: 'good#code' })).status).toBe(204)
  expect(await (await eva.call('GET', '/api/login')).json()).toMatchObject({ status: 'ready', account: { email: 'ana@example.com' } })
  expect(await (await bia.call('GET', '/api/login')).json()).toMatchObject({ status: 'signed-out' })

  await eva.call('POST', `/api/books/${id}/messages`, request)
  await ctx.books.settled(id)
  await expect.poll(() => evas.state().messages.at(-1)!.text).toBe('Hi Eva')
  await call('POST', `/api/books/${id}/messages`, { ...request, text: 'Mine' }, as(tabs.ana))
  await ctx.books.settled(id)
  await expect.poll(() => ana.state().messages.map(m => m.text)).toEqual(['Mine', 'Hi owner'])
  expect(evas.state().messages).toHaveLength(4)
  expect(bias.state().messages).toEqual([])
  for (const w of [ana, bias]) expect(JSON.stringify(w.events)).not.toContain('Private wish')
  expect(calls().map(c => !!c.home)).toEqual([true, false])
})

it('tells the others that Claude is busy, and only lets the owner or who asked stop it', async () => {
  answers({ hang: true })
  const s = (await share())!, eva = await guest(s, tabs.eva), bia = await guest(s, tabs.bia)
  await eva.call('POST', '/api/login', {}); await eva.call('POST', '/api/login/code', { code: 'good#code' })
  const evas = await eva.watch(), bias = await bia.watch()
  await eva.call('POST', `/api/books/${id}/messages`, request)
  await expect.poll(() => bias.state().turn).toMatchObject({ other: true })
  expect(evas.state().turn).not.toHaveProperty('other')
  expect((await bia.call('POST', `/api/books/${id}/cancel`, {})).status).toBe(403)
  expect((await eva.call('POST', `/api/books/${id}/cancel`, {})).status).toBe(202)
  await ctx.books.settled(id)
  await expect.poll(() => evas.state().messages.at(-1)?.status).toBe('cancelled')
})

it('erases the accounts of guests when the link ends, but not on a restart', async () => {
  answers({ hang: true }, script(1))
  const s = (await share())!, eva = await guest(s, tabs.eva), homes = () => (existsSync(join(dir, 'guests')) ? readdirSync(join(dir, 'guests')) : [])
  await eva.call('POST', '/api/login', {}); await eva.call('POST', '/api/login/code', { code: 'good#code' })
  await restart()
  await expect.poll(() => share('GET')).toMatchObject({ key: s.key })
  expect(await (await eva.call('GET', '/api/login')).json()).toMatchObject({ status: 'ready' })
  await eva.call('POST', `/api/books/${id}/messages`, request)
  expect(homes()).toHaveLength(1)
  const now = (await share('PUT'))!
  expect(homes()).toEqual([])
  expect(ctx.books.state(id).turn).toBeNull()
  // The same browser finds its conversation again.
  const back = await call('GET', `/join/${now.key}`, undefined, { cookie: eva.cookie }, now.door), cookie = back.headers.get('set-cookie')!.split(';')[0]
  expect((await watch(tabs.eva, '', tabs.eva, now.door, { cookie })).state().messages[0].text).toBe('Private wish')
  expect(await (await call('GET', '/api/login', undefined, { cookie }, now.door)).json()).toMatchObject({ status: 'signed-out' })
})

it('lists the addresses that others can reach', () => {
  const at = (address: string, internal = false, family = 'IPv4') => ({ address, internal, family }) as never
  expect(reachable({ lo: [at('127.0.0.1', true)], tailscale0: [at('100.101.1.2')], eth0: [at('192.168.0.10'), at('fe80::1', false, 'IPv6')], docker0: [at('172.17.0.1')], 'br-1a': [at('172.18.0.1')], wlan0: [at('169.254.3.3')] }))
    .toEqual([{ ip: '192.168.0.10', kind: 'network' }, { ip: '100.101.1.2', kind: 'tailscale' }])
})
