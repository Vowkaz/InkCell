import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { BookState } from '../shared/types.ts'
import { buildApp } from '../server/app.ts'
import { claudeEnv, explain } from '../server/claude.ts'

let dir: string, ctx: Awaited<ReturnType<typeof buildApp>>, id: number
const log = () => readFileSync(join(dir, 'log'), 'utf8').trim().split('\n').map(l => JSON.parse(l))
const post = (url: string, payload: object) => ctx.app.inject({ method: 'POST', url, payload })
const js = (code: string) => `\`\`\`js\n${code}\n\`\`\``
const replies = (...r: unknown[]) => { rmSync(join(dir, 'log'), { force: true }); writeFileSync(join(dir, 'replies'), JSON.stringify(r)) }
const ask = async (...r: unknown[]) => { replies(...r); await post(`/api/books/${id}/messages`, { text: 'do it' }); await ctx.books.settled(id) }
const state = (): BookState => ctx.books.state(id)
const last = () => state().messages.at(-1)!
const at = (r: number, c: number) => ctx.books.cells(id, 'Sheet1', { r1: r, c1: c, r2: r, c2: c }).cells[0][0].v

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sheets-test-'))
  process.env.SHEETS_CLAUDE_BIN = resolve('test/fake-claude.mjs')
  process.env.FAKE_LOG = join(dir, 'log')
  process.env.FAKE_REPLIES = join(dir, 'replies')
  ctx = await buildApp(dir)
  await ctx.app.listen({ host: '127.0.0.1', port: 0 })
  id = (await post('/api/books', { name: 'Test' })).json().id
})
afterEach(async () => { await ctx.app.close(); rmSync(dir, { recursive: true, force: true }) })

it('runs the script, has it checked, and keeps it as one revision', async () => {
  await ask(js('sheet("Sheet1").set("A1", [[1], ["=A1+1"]])'), 'OK')
  expect(at(1, 0)).toBe(2)
  const s = state()
  expect(s.turn).toBeNull()
  expect(last()).toMatchObject({ text: 'Done.', status: 'ok', steps: ['Changed A1:A2 in Sheet1'], script: expect.stringContaining('set("A1"'), revisionId: s.revisions.at(-1)!.id })
  expect(s.revisions.at(-1)).toMatchObject({ kind: 'claude', label: 'do it', changes: [{ tab: 'Sheet1', r1: 0, c1: 0, r2: 1, c2: 0 }] })
  const [write, check] = log()
  expect(write).toMatchObject({ session: null, tools: '' }); expect(check).toMatchObject({ session: 'session-0', tools: '' })
  expect(check.input).toMatch(/2\t=A1\+1 -> 2/)
  await post(`/api/books/${id}/revert`, { revision: s.revisions.at(-1)!.id }); expect(at(0, 0)).toBeNull()
  await post(`/api/books/${id}/revert`, { revision: state().revisions.at(-1)!.id }); expect(at(0, 0)).toBe(1)
})

it('runs a corrected script on the original workbook, not on the rejected result', async () => {
  await ask(js('sheet("Sheet1").set("A1", 1); sheet("Sheet1").set("B1", 1)'), `Wrong column.\n${js('sheet("Sheet1").set("C1", 2)')}`, 'OK')
  expect([at(0, 0), at(0, 1), at(0, 2)]).toEqual([null, null, 2])
  expect(state().revisions).toHaveLength(2)
})

it('sends script errors back to be corrected', async () => {
  await ask(js('const s = sheet("Sheet1")\ns.set("oops!", 1)'), js('sheet("Sheet1").set("A1", 5)'), 'OK')
  expect(log()[1].input).toMatch(/The script failed: Error: "oops!" is not a valid range.*\(line 2\)/)
  expect(at(0, 0)).toBe(5)
})

it('keeps nothing when the result never passes', async () => {
  const bad = `Still wrong.\n${js('sheet("Sheet1").set("A1", 1)')}`
  await ask(bad, bad, bad, bad, bad)
  expect(at(0, 0)).toBeNull(); expect(state().revisions).toHaveLength(1)
  expect(last()).toMatchObject({ status: 'error', text: expect.stringMatching(/not right after 4 tries. Still wrong.[^]*No changes were kept/) })
})

it('keeps nothing when the check itself fails', async () => {
  await ask(js('sheet("Sheet1").set("A1", 1)'), { fail: 'usage limit reached' })
  expect(at(0, 0)).toBeNull()
  expect(last()).toMatchObject({ status: 'error', text: expect.stringMatching(/limit has been reached[^]*No changes were kept/) })
})

it('answers a question without a second step or a revision', async () => {
  await ask(js('reply(`Total: ${calc("=SUM(1,2)")}`)'))
  expect(last()).toMatchObject({ text: 'Total: 3', status: 'ok', revisionId: null })
  expect(log()).toHaveLength(1); expect(state().revisions).toHaveLength(1)
})

it('can be stopped while checking, and refuses edits meanwhile', async () => {
  replies(js('sheet("Sheet1").set("A1", 1)'), { hang: true })
  await post(`/api/books/${id}/messages`, { text: 'x' })
  const done = ctx.books.settled(id)
  await expect.poll(() => state().turn?.phase, { timeout: 5000 }).toBe('checking')
  expect((await post(`/api/books/${id}/messages`, { text: 'x' })).statusCode).toBe(409)
  await post(`/api/books/${id}/cancel`, {}); await done
  expect(at(0, 0)).toBeNull(); expect(last().status).toBe('cancelled')
})

it('tells Claude about the sheet, the selection and earlier changes', async () => {
  await ctx.app.inject({ method: 'PUT', url: `/api/books/${id}/cell`, payload: { tab: 'Sheet1', r: 0, c: 1, text: 'Price' } })
  replies(js('reply("ok")'))
  await post(`/api/books/${id}/messages`, { text: 'x', selection: { tab: 'Sheet1', range: { r1: 0, c1: 1, r2: 3, c2: 1 } } }); await ctx.books.settled(id)
  expect(log()[0].input).toMatch(/1\t\tPrice[^]*Sheet1!B1:B4[^]*Edited B1 in Sheet1/)
})

it('is closed to other sites', async () => {
  const get = (headers: Record<string, string>) => ctx.app.inject({ url: '/api/books', headers })
  expect((await get({ host: 'evil.com' })).statusCode).toBe(403)
  expect((await get({ host: 'localhost:4680', origin: 'https://evil.com' })).statusCode).toBe(403)
  expect((await get({ host: 'localhost:4680', origin: 'http://localhost:4680' })).statusCode).toBe(200)
  expect((await get({ host: '192.168.0.10:4680' })).statusCode).toBe(403)
  const open = await buildApp(join(dir, 'open'), ['192.168.0.10'])
  const ask = async (headers: Record<string, string>) => (await open.app.inject({ url: '/api/books', headers })).statusCode
  expect(await ask({ host: '192.168.0.10:4680', origin: 'http://192.168.0.10:4680' })).toBe(200)
  expect(await ask({ host: '192.168.0.10:4680', origin: 'http://evil.com' })).toBe(403)
  expect(await ask({ host: 'evil.com' })).toBe(403)
  await open.app.close()
})

it('says so when Claude Code is missing', async () => {
  process.env.SHEETS_CLAUDE_BIN = '/nope/claude'
  await ask('x')
  expect(state().messages.at(-1)!.text).toMatch(/was not found/)
})

it('keeps API keys away from Claude and explains errors', () => {
  expect(claudeEnv({ ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'u', CLAUDECODE: '1', CLAUDE_CODE_OAUTH_TOKEN: 't', PATH: 'p' })).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: 't', PATH: 'p' })
  expect(explain('Not logged in · Please run /login')).toMatch(/signed out/)
  expect(explain('boom')).toMatch(/boom/)
})
