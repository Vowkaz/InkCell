import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { AccessState, BookInfo, LogEntry, SessionState } from '../shared/types.ts'
import { agent, call, cookieOf, ctx, dir, id, member, PASSWORD, signIn, team, watch, write } from './team-kit.ts'

type Headers = Record<string, string>
const list = async (headers: Headers) => await (await call('GET', '/api/books', undefined, headers)).json() as BookInfo[]
const setLink = (headers: Headers, book: number, role: string | null, renew = false) => call('PUT', `/api/books/${book}/link`, { role, renew }, headers).then(r => r.status)
const access = async (headers: Headers, book: number) => await (await call('GET', `/api/books/${book}/access`, undefined, headers)).json() as AccessState
const follow = (code: string, headers: Headers = {}, body: object = {}) => call('POST', '/api/link', { code, ...body }, headers)
const login = async (headers: Headers) => { await call('POST', '/api/login', {}, headers); return (await call('POST', '/api/login/code', { code: 'good#code' }, headers)).status }
const messages = (who: number) => ctx.books.state(id, `account-${who}`).messages.map(m => m.text)
const ask = (headers: Headers, text: string) => call('POST', `/api/books/${id}/messages`, { text, model: 'sonnet', web: false }, headers).then(r => r.status)
function answers(...replies: unknown[]) {
  process.env.FAKE_LOG = join(dir, 'log'); process.env.FAKE_REPLIES = join(dir, 'replies')
  writeFileSync(join(dir, 'replies'), JSON.stringify(replies))
}

it('lets someone share one workbook with a person who has no account', async () => {
  const ana = await team(), bia = await member(ana, 'Bia', null)
  const { id: hers } = await (await call('POST', '/api/books', { name: 'Hers' }, bia.headers)).json()
  expect((await access(bia.headers, hers)).link).toBeNull()
  expect(await setLink(bia.headers, hers, 'edit')).toBe(204)
  const { code } = (await access(bia.headers, hers)).link!
  expect((await follow(code)).status).toBe(401)
  expect((await follow(code, {}, { name: 'Caio', password: 'short' })).status).toBe(400)
  expect((await follow(code, {}, { name: 'bia', password: PASSWORD })).status).toBe(409)
  const res = await follow(code, {}, { name: 'Caio', password: PASSWORD }), caio = cookieOf(res)
  expect(await res.json() as { book: number; session: SessionState }).toMatchObject({ book: hers, session: { account: { name: 'Caio', admin: false } } })
  // Only that one, and without deciding who else comes in.
  expect(await list(caio)).toMatchObject([{ id: hers, role: 'edit' }])
  expect(await setLink(caio, hers, 'edit')).toBe(403); expect((await call('GET', '/api/accounts', undefined, caio)).status).toBe(403)
  expect((await signIn('Caio')).status).toBe(200)
  const log = await (await call('GET', '/api/log', undefined, ana)).json() as LogEntry[]
  expect(log.map(e => [e.event, e.who?.name])).toEqual(expect.arrayContaining([['link', 'Bia'], ['linked', 'Caio'], ['account-added', 'Caio']]))
  expect(JSON.stringify(log)).not.toContain(code)
})

it('opens to who already has an account, and never lowers what they can do', async () => {
  const ana = await team(), bia = await member(ana, 'Bia', null), caio = await member(ana, 'Caio', 'manage'), bot = await agent(ana, 'Sales', null)
  await setLink(ana, id, 'read')
  const { code } = (await access(ana, id)).link!
  for (const who of [bia, caio]) expect(await (await follow(code, who.headers)).json()).toMatchObject({ book: id })
  expect([await list(bia.headers), await list(caio.headers)]).toMatchObject([[{ role: 'read' }], [{ role: 'manage' }]])
  // A stronger link gives more, and keeps its code.
  await setLink(ana, id, 'edit'); expect((await access(ana, id)).link!.code).toBe(code)
  await follow(code, bia.headers); expect(await list(bia.headers)).toMatchObject([{ role: 'edit' }])
  expect((await follow(code, bot.headers)).status).toBe(403)
})

it('ends a link, alone or with a new one, without sending away who came by it', async () => {
  const ana = await team(), bia = await member(ana, 'Bia', null), caio = await member(ana, 'Caio', null)
  await setLink(ana, id, 'edit')
  const old = (await access(ana, id)).link!.code
  await follow(old, bia.headers)
  await setLink(ana, id, 'edit', true)
  const now = (await access(ana, id)).link!.code
  expect(now).not.toBe(old); expect((await follow(old, caio.headers)).status).toBe(404)
  await setLink(ana, id, null)
  expect((await follow(now, caio.headers)).status).toBe(404); expect((await follow(now, {}, { name: 'Eva', password: PASSWORD })).status).toBe(404)
  expect(ctx.accounts.list().map(a => a.name)).not.toContain('Eva')
  expect((await write(bia.headers)).status).toBe(204)
})

it('gives each person their own Claude account and conversation', async () => {
  answers('Hi Bia', 'Hi Ana')
  ctx.books.store.addMessage(id, { role: 'user', text: 'Before the team', status: 'ok', revisionId: null })
  const ana = await team(), bia = await member(ana), caio = await member(ana, 'Caio', 'read')
  // Not even an administrator uses the account of the computer.
  await ask(ana, 'Without an account'); await ctx.books.settled(id)
  expect(messages(1).at(-1)).toMatch(/signed out/); expect(existsSync(join(dir, 'log'))).toBe(false)
  expect([await login(ana), await login(bia.headers)]).toEqual([204, 204])
  const hers = await watch(bia.headers), mine = await watch(ana)
  expect(await ask(caio.headers, 'x')).toBe(403)
  await ask(bia.headers, 'Secret of Bia'); await ctx.books.settled(id)
  await ask(ana, 'Secret of Ana'); await ctx.books.settled(id)
  expect(messages(bia.id)).toEqual(['Secret of Bia', 'Hi Bia'])
  await expect.poll(() => JSON.stringify(mine.events)).toContain('Hi Ana')
  expect(JSON.stringify(mine.events)).toContain('Before the team'); expect(JSON.stringify(mine.events)).not.toContain('Secret of Bia')
  expect(JSON.stringify(hers.events)).not.toMatch(/Secret of Ana|Before the team/)
  const homes = readFileSync(join(dir, 'log'), 'utf8').trim().split('\n').map(l => JSON.parse(l).home as string)
  expect(homes.map(h => h.split('/').at(-1))).toEqual([`account-${bia.id}`, 'account-1'])
})

it('stops a request, and erases the Claude account, when the access ends', async () => {
  answers({ hang: true }, { hang: true })
  const ana = await team(), bia = await member(ana), caio = await member(ana, 'Caio')
  await login(bia.headers)
  await ask(bia.headers, 'slow')
  expect((await call('POST', `/api/books/${id}/cancel`, {}, caio.headers)).status).toBe(403)
  await call('PUT', `/api/books/${id}/access`, { account: caio.id, role: 'read' }, ana)
  expect(ctx.books.asking(id)).toBe(`account-${bia.id}`)
  await call('PUT', `/api/books/${id}/access`, { account: bia.id, role: 'read' }, ana)
  expect(ctx.books.asking(id)).toBeUndefined()
  await call('PUT', `/api/books/${id}/access`, { account: bia.id, role: 'edit' }, ana)
  await ask(bia.headers, 'slow again')
  expect(readdirSync(join(dir, 'accounts'))).toContain(`account-${bia.id}`)
  await call('DELETE', `/api/accounts/${bia.id}`, undefined, ana)
  expect(ctx.books.asking(id)).toBeUndefined()
  expect(readdirSync(join(dir, 'accounts'))).not.toContain(`account-${bia.id}`)
})
