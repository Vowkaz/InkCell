import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { BookState } from '../shared/types.ts'
import { buildApp } from '../server/app.ts'
import { claudeEnv, explain } from '../server/claude.ts'

let dir: string, ctx: Awaited<ReturnType<typeof buildApp>>, id: number
const log = () => readFileSync(join(dir, 'log'), 'utf8').trim().split('\n').map(l => JSON.parse(l))
const post = (url: string, payload: object) => ctx.app.inject({ method: 'POST', url, payload })
const ask = async (script: unknown[]) => { const r = await post(`/api/books/${id}/messages`, { text: JSON.stringify(script) }); await ctx.books.settled(id); return r }
const state = (): BookState => ctx.books.state(id)
const at = (r: number, c: number) => ctx.books.cells(id, 'Sheet1', { r1: r, c1: c, r2: r, c2: c }).cells[0][0].v

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sheets-test-'))
  process.env.SHEETS_CLAUDE_BIN = resolve('test/fake-claude.mjs')
  process.env.FAKE_LOG = join(dir, 'log')
  ctx = await buildApp(dir)
  await ctx.app.listen({ host: '127.0.0.1', port: 0 })
  id = (await post('/api/books', { name: 'Test' })).json().id
})
afterEach(async () => { await ctx.app.close(); rmSync(dir, { recursive: true, force: true }) })

it('applies a request as one revision and can undo and redo it', async () => {
  await ask([['tool', 'set_cells', { tab: 'Sheet1', start: 'A1', values: [[1], ['=A1+1']] }], ['say', 'hi']])
  expect(at(1, 0)).toBe(2)
  const s = state()
  expect(s.turn).toBeNull()
  expect(s.messages.at(-1)).toMatchObject({ role: 'claude', status: 'ok', text: '[Done.]hi', revisionId: s.revisions.at(-1)!.id })
  expect(s.revisions.at(-1)).toMatchObject({ kind: 'claude', changes: [{ tab: 'Sheet1', r1: 0, c1: 0, r2: 1, c2: 0 }] })
  await post(`/api/books/${id}/revert`, { revision: s.revisions.at(-1)!.id })
  expect(at(0, 0)).toBeNull()
  await post(`/api/books/${id}/revert`, { revision: state().revisions.at(-1)!.id })
  expect(at(0, 0)).toBe(1)
})

it('resumes the conversation and tells Claude about manual edits once', async () => {
  await ask([['say', 'a']])
  await ctx.app.inject({ method: 'PUT', url: `/api/books/${id}/cell`, payload: { tab: 'Sheet1', r: 0, c: 1, text: '12' } })
  await ask([['say', 'b']]); await ask([['say', 'c']])
  const l = log()
  expect(l.map(x => x.session)).toEqual([null, 'session-1', 'session-1'])
  expect(l[1].input).toContain('Sheet1!B1 by hand'); expect(l[2].input).not.toContain('by hand')
})

it('rolls everything back when a request fails', async () => {
  await ask([['tool', 'set_cells', { tab: 'Sheet1', start: 'A1', values: [[1]] }], ['fail', 'usage limit reached']])
  expect(at(0, 0)).toBeNull()
  expect(state().revisions).toHaveLength(1)
  expect(state().messages.at(-1)).toMatchObject({ status: 'error', text: expect.stringMatching(/limit has been reached[^]*No changes were kept/) })
})

it('rolls back when stopped, and refuses edits while working', async () => {
  await post(`/api/books/${id}/messages`, { text: JSON.stringify([['tool', 'set_cells', { tab: 'Sheet1', start: 'A1', values: [[1]] }], ['hang']]) })
  const done = ctx.books.settled(id)
  await expect.poll(() => state().turn?.steps, { timeout: 5000 }).toEqual(['Wrote A1 in Sheet1'])
  expect((await post(`/api/books/${id}/messages`, { text: 'x' })).statusCode).toBe(409)
  await post(`/api/books/${id}/cancel`, {})
  await done
  expect(at(0, 0)).toBeNull()
  expect(state().messages.at(-1)?.status).toBe('cancelled')
})

it('returns tool mistakes to Claude without failing the request', async () => {
  await ask([['tool', 'read_range', { tab: 'Nope', range: 'A1' }], ['tool', 'set_cells', { tab: 'Sheet1', start: 'A1', values: [['=1/0']] }]])
  expect(state().messages.at(-1)!.text).toMatch(/no tab named "Nope"[^]*#DIV\/0!/)
})

it('is closed to other sites and old tokens', async () => {
  const get = (headers: Record<string, string>) => ctx.app.inject({ url: '/api/books', headers })
  expect((await get({ host: 'evil.com' })).statusCode).toBe(403)
  expect((await get({ host: 'localhost:4680', origin: 'https://evil.com' })).statusCode).toBe(403)
  expect((await get({ host: 'localhost:4680', origin: 'http://localhost:4680' })).statusCode).toBe(200)
  expect((await post('/mcp/nope', {})).statusCode).toBe(404)
})

it('says so when Claude Code is missing', async () => {
  process.env.SHEETS_CLAUDE_BIN = '/nope/claude'
  await ask([['say', 'x']])
  expect(state().messages.at(-1)!.text).toMatch(/was not found/)
})

it('keeps API keys away from Claude and explains errors', () => {
  expect(claudeEnv({ ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'u', CLAUDECODE: '1', CLAUDE_CODE_OAUTH_TOKEN: 't', PATH: 'p' })).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: 't', PATH: 'p' })
  expect(explain('Not logged in · Please run /login')).toMatch(/signed out/)
  expect(explain('boom')).toMatch(/boom/)
})
