import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { BookState } from '../shared/types.ts'
import { buildApp } from '../server/app.ts'
import { claudeEnv, explain } from '../server/claude.ts'
import { importXlsx } from '../server/files.ts'
import { fileWith } from './chart-files.ts'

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
  dir = mkdtempSync(join(tmpdir(), 'inkcell-test-'))
  process.env.INKCELL_CLAUDE_BIN = resolve('test/fake-claude.mjs')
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

const questions = '```search\nCDI in January 2026?\n```'
const findings = JSON.stringify([{ question: 1, answer: '1.1642%', note: 'Sources differ.', sources: [{ title: 'BCB', url: 'https://bcb.gov.br/cdi' }] }])
const askWeb = async (...r: unknown[]) => { replies(...r); await post(`/api/books/${id}/messages`, { text: 'CDI', web: true }); await ctx.books.settled(id) }

it('searches in a separate call that never sees the workbook', async () => {
  await ctx.app.inject({ method: 'PUT', url: `/api/books/${id}/cell`, payload: { tab: 'Sheet1', r: 0, c: 0, text: 'Segredo' } })
  await askWeb(questions, findings, js('sheet("Sheet1").set("B1", 0.011642)'), 'OK')
  const calls = log()
  expect(calls.map(c => [c.tools, c.allowed])).toEqual([['', null], ['WebSearch', 'WebSearch'], ['', null], ['', null]])
  expect(calls[1].session).toBeNull()
  expect(calls[1].input).toContain('CDI in January 2026?')
  expect(calls[1].input).not.toContain('Segredo')
  expect(calls[2]).toMatchObject({ session: 'session-0', input: expect.stringContaining('1.1642%') })
  expect(at(0, 1)).toBe(0.011642)
  expect(last()).toMatchObject({ text: 'Done.', web: [{ question: 'CDI in January 2026?', note: 'Sources differ.', sources: [{ title: 'BCB', url: 'https://bcb.gov.br/cdi' }] }] })
})

it('does not search when Web is off', async () => {
  await ask(questions)
  expect(log()).toHaveLength(1)
  expect(last()).toMatchObject({ text: 'This needs the web. Turn on Web and send it again.', status: 'ok', web: null })
})

it('searches only once', async () => {
  await askWeb(questions, findings, questions)
  expect(log()).toHaveLength(3)
  expect(last()).toMatchObject({ status: 'error', web: [{ question: 'CDI in January 2026?' }] })
  expect(state().revisions).toHaveLength(1)
})

it('refuses a search asked for while checking, and says why', async () => {
  const script = js('sheet("Sheet1").set("A1", 1)')
  await askWeb(script, questions)
  expect(log()).toHaveLength(2)
  expect(last()).toMatchObject({ status: 'error', web: null, text: expect.stringMatching(/asked for a web search too late/) }); expect(at(0, 0)).toBeNull()
  await ask(script, questions)
  expect(last()).toMatchObject({ status: 'error', text: expect.stringMatching(/Turn on Web/) })
})

it('says which questions did not fit in the search', async () => {
  await askWeb('```search\n1a\n2a\n3a\n4a\n5a\n6a\n```', findings, js('sheet("Sheet1").set("A1", 1)'), 'OK')
  expect(log()[1].input).toContain('5a'); expect(log()[1].input).not.toContain('6a')
  expect(log()[2].input).toContain('Not searched')
  expect(last().web![5]).toEqual({ question: '6a', answer: '', note: 'Not searched: a request can look up 5 questions.', sources: [] })
})

it('keeps nothing when the search fails, and still says what was asked', async () => {
  await askWeb(questions, 'oops')
  expect(at(0, 0)).toBeNull(); expect(state().revisions).toHaveLength(1)
  expect(last()).toMatchObject({ status: 'error', text: expect.stringMatching(/web search did not return/), web: [{ question: 'CDI in January 2026?', answer: '', sources: [] }] })
})

it('can be stopped while searching', async () => {
  replies(questions, { hang: true })
  await post(`/api/books/${id}/messages`, { text: 'CDI', web: true })
  const done = ctx.books.settled(id)
  await expect.poll(() => state().turn?.phase, { timeout: 5000 }).toBe('searching')
  await expect.poll(() => log().length, { timeout: 5000 }).toBe(2)
  await post(`/api/books/${id}/cancel`, {}); await done
  expect(last()).toMatchObject({ status: 'cancelled', web: [{ question: 'CDI in January 2026?' }] })
})

it('tells the user and Claude which totals were recalculated', async () => {
  await ask(js('sheet("Sheet1").set("A1", [[1], ["=A1+1"]])'), 'OK')
  await ask(js('sheet("Sheet1").set("A1", 5)'), 'OK')
  expect(last().steps).toEqual(['Changed A1 in Sheet1', 'Recalculated A2 in Sheet1'])
  expect(state().revisions.at(-1)!.changes).toContainEqual({ tab: 'Sheet1', r1: 1, c1: 0, r2: 1, c2: 0 })
  expect(log()[1].input).toContain('Sheet1!A2: 2 became 6')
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
  expect((await post(`/api/books/${id}/paste`, { tab: 'Sheet1', r: 0, c: 0, rows: [['1']] })).statusCode).toBe(409)
  await post(`/api/books/${id}/cancel`, {}); await done
  expect(at(0, 0)).toBeNull(); expect(last().status).toBe('cancelled')
})

it('tells Claude about the sheet, the selection and earlier changes', async () => {
  await ctx.app.inject({ method: 'PUT', url: `/api/books/${id}/cell`, payload: { tab: 'Sheet1', r: 0, c: 1, text: 'Price' } })
  replies(js('reply("ok")'))
  await post(`/api/books/${id}/messages`, { text: 'x', selection: { tab: 'Sheet1', range: { r1: 0, c1: 1, r2: 3, c2: 1 } } }); await ctx.books.settled(id)
  expect(log()[0].input).toMatch(/1\t\tPrice[^]*Sheet1!B1:B4[^]*Edited B1 in Sheet1/)
})

it('pastes a block by hand as one revision, and clears it', async () => {
  const rows = [['00123', '1234.56', 'true'], ['', '=C2*2', '12345678000199123']]
  expect((await post(`/api/books/${id}/paste`, { tab: 'Sheet1', r: 1, c: 1, rows })).statusCode).toBe(204)
  expect([at(1, 1), at(1, 2), at(1, 3), at(2, 1), at(2, 2), at(2, 3)]).toEqual(['00123', 1234.56, true, null, 2469.12, '12345678000199123'])
  expect(state().revisions.slice(1).map(r => [r.kind, r.label])).toEqual([['manual', 'Pasted B2:D3 in Sheet1']])
  await post(`/api/books/${id}/clear`, { tab: 'Sheet1', range: { r1: 1, c1: 1, r2: 2, c2: 2 } })
  expect([at(1, 1), at(2, 2), at(1, 3)]).toEqual([null, null, true])
  await post(`/api/books/${id}/revert`, { revision: state().revisions.at(-1)!.id }); expect(at(1, 1)).toBe('00123')
  const count = state().revisions.length
  await post(`/api/books/${id}/clear`, { tab: 'Sheet1', range: { r1: 50, c1: 9, r2: 50, c2: 9 } })
  expect((await post(`/api/books/${id}/paste`, { tab: 'Sheet1', r: 199_999, c: 0, rows: [['1'], ['2']] })).statusCode).toBe(400)
  expect(state().revisions).toHaveLength(count)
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
  process.env.INKCELL_CLAUDE_BIN = '/nope/claude'
  await ask('x')
  expect(state().messages.at(-1)!.text).toMatch(/was not found/)
})

it('keeps API keys away from Claude and explains errors', () => {
  expect(claudeEnv({ ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'u', CLAUDECODE: '1', CLAUDE_CODE_OAUTH_TOKEN: 't', PATH: 'p' })).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: 't', PATH: 'p' })
  expect(claudeEnv({ ANTHROPIC_API_KEY: 'k', ANTHROPIC_PROFILE: 'x', CLAUDE_CONFIG_DIR: '/owner', CLAUDE_CODE_OAUTH_TOKEN: 't', BROWSER: 'firefox', PATH: 'p' }, '/guest')).toEqual({ CLAUDE_CONFIG_DIR: '/guest', ANTHROPIC_CONFIG_DIR: '/guest/anthropic', BROWSER: 'true', PATH: 'p' })
  expect(explain('Not logged in · Please run /login')).toBe('Claude Code is signed out. Sign in, then try again.')
  expect(explain('boom')).toMatch(/boom/)
})

const on = (path: string, body: object) => post(`/api/books/${id}/${path}`, { tab: 'Sheet1', ...body })
const get = async (path: string) => (await ctx.app.inject({ method: 'GET', url: `/api/books/${id}/${path}` })).json()
const column = () => ctx.books.cells(id, 'Sheet1', { r1: 0, c1: 0, r2: 5, c2: 0 }).cells.map(r => r[0].v)

it('makes a table, sorts and filters it, each as a revision that can be undone', async () => {
  await on('paste', { r: 0, c: 0, rows: [['Name', 'Value'], ['b', '2'], ['a', '1'], ['c', '3']] })
  expect((await on('table', { range: { r1: 1, c1: 0, r2: 1, c2: 0 } })).statusCode).toBe(204)
  expect(state().tabs[0]).toMatchObject({ tables: [{ r1: 0, c1: 0, r2: 3, c2: 1, filters: {} }], hidden: [] })
  await on('sort', { r: 0, c: 0, descending: false }); expect(column().slice(0, 4)).toEqual(['Name', 'a', 'b', 'c'])
  await on('filter', { r: 0, c: 0, filter: { keep: false, values: ['b'] } })
  expect(state().tabs[0].hidden).toEqual([[2, 2]])
  expect(await get('values?tab=Sheet1&r=0&c=0&q=B')).toEqual({ total: 1, values: [{ key: 'b', cell: { v: 'b' }, count: 1 }] })
  expect(await get('stats?tab=Sheet1&r1=0&c1=1&r2=199999&c2=1')).toEqual({ count: 3, numbers: 2, sum: 4, min: 1, max: 3 })
  expect(state().revisions.slice(-3).map(r => r.label)).toEqual(['Made A1:B4 a table in Sheet1', 'Sorted by column A in Sheet1', 'Filtered column A in Sheet1'])
  await post(`/api/books/${id}/revert`, { revision: state().revisions.at(-1)!.id }); expect(state().tabs[0].hidden).toEqual([])
  await on('untable', { range: { r1: 2, c1: 1, r2: 2, c2: 1 } }); expect(state().tabs[0].tables).toBeUndefined()
  expect((await on('sort', { r: 0, c: 0, descending: false })).json().error).toBe('There is no table in Sheet1.')
  expect((await on('table', { range: { r1: 9, c1: 9, r2: 9, c2: 9 } })).statusCode).toBe(400)
})

it('resizes columns and rows by hand, and undoes it', async () => {
  expect((await on('resize', { axis: 'columns', from: 1, to: 2, px: 200 })).statusCode).toBe(204)
  await on('resize', { axis: 'rows', from: 4, to: 4, px: 60 })
  expect(state().tabs[0]).toMatchObject({ widths: { 1: 200, 2: 200 }, heights: { 4: 60 } })
  expect(state().revisions.slice(-2).map(r => r.label)).toEqual(['Resized columns in Sheet1', 'Resized rows in Sheet1'])
  await post(`/api/books/${id}/revert`, { revision: state().revisions.at(-1)!.id }); expect(state().tabs[0].heights).toBeUndefined()
  expect((await on('resize', { axis: 'rows', from: 4, to: 3, px: 60 })).statusCode).toBe(400)
})

it('leaves hidden rows alone when pasting and clearing, and takes in new rows', async () => {
  await on('paste', { r: 0, c: 0, rows: [['Name'], ['a'], ['b'], ['c']] })
  await on('table', { range: { r1: 0, c1: 0, r2: 0, c2: 0 } })
  await on('filter', { r: 0, c: 0, filter: { keep: false, values: ['b'] } })
  await on('paste', { r: 1, c: 0, rows: [['x'], ['y'], ['z']] })
  expect(column()).toEqual(['Name', 'x', 'b', 'y', 'z', null])
  expect(state().revisions.at(-1)!.label).toBe('Pasted A2:A5 in Sheet1'); expect(state().tabs[0].tables![0].r2).toBe(4)
  await on('clear', { range: { r1: 1, c1: 0, r2: 3, c2: 0 } }); expect(column()).toEqual(['Name', null, 'b', null, 'z', null])
  await ctx.app.inject({ method: 'PUT', url: `/api/books/${id}/cell`, payload: { tab: 'Sheet1', r: 5, c: 0, text: 'w' } })
  expect(state().tabs[0].tables![0].r2).toBe(5)
})

const reading = (label: string, value: number | null, doubt: string | null = null) => JSON.stringify({ kind: 'Informe', issuer: 'Banco', taxId: '00.000.000/0001-91', holder: null, period: '2025', items: [{ page: 1, section: null, code: '06', label, source: null, values: [{ name: 'Rendimento', value }], doubt }] })
const upload = async (files: Record<string, string>, text = 'IRPF', to = 'pdfs', more: Record<string, string> = {}) => {
  const form = new FormData()
  form.append('name', 'Informes'); form.append('text', text)
  for (const [k, v] of Object.entries(more)) form.append(k, v)
  for (const [name, answer] of Object.entries(files)) form.append('file', new Blob([name.endsWith('.txt') ? answer : `%PDF-1.4\n${answer}`]), name)
  const { port } = ctx.app.server.address() as { port: number }
  const res = await fetch(`http://127.0.0.1:${port}/api/${to}`, { method: 'POST', body: form })
  const body = JSON.parse(await res.text() || '{}') as { id?: number; error?: string }
  if (body.id) id = body.id
  await ctx.books.settled(id)
  return { status: res.status, ...body }
}
const fromDocs = js('sheet("Sheet1").set("A1", documents.map(d => [d.file, "\'" + d.taxId, d.items[0].values[0].value]))')

it('builds a workbook from PDFs, each read on its own', async () => {
  replies(fromDocs, 'OK')
  expect((await upload({ 'a.pdf': reading('CDB', 1234.56), 'b.pdf': reading('LCI', 789.1) })).status).toBe(200)
  expect([at(0, 0), at(0, 1), at(0, 2), at(1, 0), at(1, 2)]).toEqual(['a.pdf', '00.000.000/0001-91', 1234.56, 'b.pdf', 789.1])
  const calls = log()
  expect(calls.filter(c => c.pdf)).toHaveLength(2)
  for (const c of calls.filter(c => c.pdf)) expect(c).toMatchObject({ tools: '', allowed: null, session: null, saved: false, input: expect.stringContaining('IRPF') })
  const [write, check] = calls.filter(c => !c.pdf)
  expect(write.input).toMatch(/<documents>[^]*1234\.56[^]*<\/documents>/); expect(check.input).toContain('<read_but_in_no_cell count="0">')
  expect(state()).toMatchObject({ name: 'Informes', waiting: null }); expect(state().messages[0].text).toBe('IRPF\n\na.pdf\nb.pdf')
  expect(state().revisions.map(r => r.kind)).toEqual(['import', 'claude'])
})

it('tells Claude which amounts did not get to the workbook', async () => {
  replies(js('sheet("Sheet1").set("A1", 1)'), fromDocs, 'OK')
  await upload({ 'a.pdf': reading('CDB', 1234.56) })
  expect(log().filter(c => !c.pdf)[1].input).toContain('<read_but_in_no_cell count="1">\na.pdf, page 1: CDB, Rendimento: 1234.56')
  expect(at(0, 2)).toBe(1234.56)
})

it('waits for the person when a PDF cannot be read, then goes on without it', async () => {
  replies(fromDocs, 'OK')
  await upload({ 'ok.pdf': reading('CDB', 5), 'locked.pdf': '/Encrypt', 'odd.pdf': '{"items": [{"page": 1}]}' })
  expect(last()).toMatchObject({ status: 'error', text: 'Could not read locked.pdf: It is protected by a password.\nCould not read odd.pdf: It could not be read.\n\nThe other PDFs were read. Go on without these, or open all of them again.' })
  expect(state().waiting).toEqual({ read: 1, failed: 2 }); expect(at(0, 0)).toBeNull()
  expect((await post(`/api/books/${id}/continue`, {})).statusCode).toBe(202); await ctx.books.settled(id)
  expect([at(0, 0), at(1, 0)]).toEqual(['ok.pdf', null]); expect(state().waiting).toBeNull()
  expect((await post(`/api/books/${id}/continue`, {})).statusCode).toBe(404)
})

it('keeps what was read when building fails, so it can be tried again', async () => {
  replies({ fail: 'boom' }, fromDocs, 'OK')
  await upload({ 'a.pdf': reading('CDB', 5) })
  expect(last().status).toBe('error'); expect(state().waiting).toEqual({ read: 1, failed: 0 })
  await post(`/api/books/${id}/continue`, {}); await ctx.books.settled(id)
  expect(at(0, 2)).toBe(5)
})

it('says so when no PDF could be read', async () => {
  replies()
  await upload({ 'a.pdf': '{"unreadable": true}' })
  expect(last().text).toMatch(/No PDF could be read/); expect(state().waiting).toBeNull(); expect(log()).toHaveLength(1)
})

it('never searches the web in a request with PDFs, even when Web is on', async () => {
  replies(questions, questions)
  await upload({ 'a.pdf': reading('CDB', 5) })
  await post(`/api/books/${id}/messages`, { text: 'CDI', web: true }); await ctx.books.settled(id)
  expect(log().map(c => c.tools)).toEqual(['', '', ''])
  expect(last()).toMatchObject({ status: 'error', web: null, text: expect.stringMatching(/off while a request uses PDFs/) })
})

it('refuses files that are not PDFs, too many of them and an empty request', async () => {
  const count = ctx.books.store.books().length
  expect(await upload({ 'x.txt': 'hello' })).toMatchObject({ status: 400, error: 'x.txt is not a PDF.' })
  expect((await upload(Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`${i}.pdf`, 'x'])))).error).toBe('Too many PDFs. The limit is 20 at a time.')
  expect((await upload({ 'a.pdf': 'x' }, ' ')).status).toBe(400)
  expect(ctx.books.store.books()).toHaveLength(count)
})

it('puts PDFs into a workbook that already has data', async () => {
  await ctx.app.inject({ method: 'PUT', url: `/api/books/${id}/cell`, payload: { tab: 'Sheet1', r: 0, c: 0, text: 'Banco' } })
  replies(js('sheet("Sheet1").set("A2", [documents[0].issuer, documents[0].items[0].values[0].value])'), 'OK')
  const was = id
  const selection = JSON.stringify({ tab: 'Sheet1', range: { r1: 0, c1: 0, r2: 0, c2: 1 } })
  expect((await upload({ 'a.pdf': reading('CDB', 5) }, 'preencha', `books/${id}/pdfs`, { selection, web: 'true' })).status).toBe(202)
  expect(id).toBe(was); expect([at(0, 0), at(1, 0), at(1, 1)]).toEqual(['Banco', 'Banco', 5])
  const [read, write] = log()
  expect(read).toMatchObject({ pdf: true, tools: '' }); expect(read.input).not.toContain('Sheet1')
  expect(write.input).toMatch(/1\tBanco[^]*Sheet1!A1:B1[^]*<documents>/)
  await post(`/api/books/${id}/revert`, { revision: state().revisions.at(-1)!.id }); expect([at(0, 0), at(1, 0)]).toEqual(['Banco', null])
})

it('refuses PDFs while busy, with a bad selection or for a missing workbook', async () => {
  const pdf = { 'a.pdf': reading('CDB', 5) }
  expect((await upload(pdf, 'x', `books/${id}/pdfs`, { selection: '{' })).status).toBe(400)
  expect(state().messages).toHaveLength(0)
  replies({ hang: true })
  await post(`/api/books/${id}/messages`, { text: 'x' })
  const form = new FormData(); form.append('text', 'x'); form.append('file', new Blob(['%PDF-1.4\n']), 'a.pdf')
  const { port } = ctx.app.server.address() as { port: number }
  const send = async (to: number) => (await fetch(`http://127.0.0.1:${port}/api/books/${to}/pdfs`, { method: 'POST', body: form })).status
  expect(await send(id)).toBe(409); expect(await send(999)).toBe(404)
  const done = ctx.books.settled(id); await post(`/api/books/${id}/cancel`, {}); await done
})

it('shows, moves, resizes and deletes a chart by hand, and undoes it', async () => {
  const { snapshot } = await importXlsx(await fileWith())
  const book = ctx.books.create('Charts', snapshot, 'Opened x.xlsx')
  const charts = async () => (await ctx.app.inject({ url: `/api/books/${book}/charts?tab=Data` })).json()
  const change = (path: string, payload: object) => post(`/api/books/${book}/${path}`, { tab: 'Data', chart: 1, ...payload })
  const labels = () => ctx.books.state(book).revisions.map(r => r.label)
  const first = await charts()
  expect(first.version).toBe(ctx.books.state(book).version); expect(first.charts[0]).toMatchObject({ id: 1, drawn: true, title: 'Sales' })
  expect(ctx.books.state(book).tabs[0].charts).toBe(1); expect(JSON.stringify(ctx.books.state(book))).not.toContain('chartSpace')
  const at = { ...first.charts[0].at, r: 9 }
  expect((await change('chart', { at })).statusCode).toBe(204); expect((await charts()).charts[0].at).toEqual(at)
  await change('chart', { at: { ...at, w: 500 } }); expect((await charts()).charts[0].at.w).toBe(500)
  await change('chart/delete', {}); expect((await charts()).charts).toEqual([])
  expect(labels()).toEqual(['Opened x.xlsx', 'Moved the chart "Sales" in Data', 'Resized the chart "Sales" in Data', 'Deleted the chart "Sales" from Data'])
  expect((await change('chart', { at })).statusCode).toBe(400)
  expect((await change('chart', { at: { ...at, w: -1 } })).statusCode).toBe(400)
  await post(`/api/books/${book}/revert`, { revision: ctx.books.state(book).revisions.at(-1)!.id })
  expect((await charts()).charts[0].at.w).toBe(500)
  expect((await ctx.app.inject({ url: `/api/books/${book}/charts?tab=Nope` })).statusCode).toBe(404)
  // While Claude works, nothing else changes the workbook.
  replies(js('sheet("Data").set("A9", 1)'), 'OK')
  await post(`/api/books/${book}/messages`, { text: 'do it' })
  expect((await change('chart/delete', {})).statusCode).toBe(409)
  await ctx.books.settled(book)
})

it('makes a chart by request, marks it, and undoes it', async () => {
  await ask(js(`const s = sheet("Sheet1"); s.set("A1", [["Month", "Sales"], ["jan", 10], ["feb", 30]])
    s.chart({ type: "columns", title: "Sales by month", categories: "A2:A3", series: [{ name: "Sheet1!B1", values: "B2:B3" }] })`), 'OK')
  const charts = async () => (await ctx.app.inject({ url: `/api/books/${id}/charts?tab=Sheet1` })).json().charts
  expect(last()).toMatchObject({ text: 'Done.', steps: ['Created the chart "Sales by month" in Sheet1', 'Changed A1:B3 in Sheet1'] })
  expect(state().revisions.at(-1)!.changes[0]).toMatchObject({ tab: 'Sheet1', chart: 1, r1: 1, c1: 3 })
  expect(log()[1].input).toContain('Sales, values Sheet1!B2:B3: 10, 30')
  expect((await charts())[0]).toMatchObject({ drawn: true, title: 'Sales by month', series: [{ name: 'Sales', values: [10, 30] }] })
  await post(`/api/books/${id}/revert`, { revision: state().revisions.at(-1)!.id })
  expect(await charts()).toEqual([])
})

it('sends the conversation so far, so that a short answer still makes sense', async () => {
  replies('No changes yet, which value?'.replace(/^/, '```js\nreply("') + '")\n```')
  await post(`/api/books/${id}/messages`, { text: 'the reserve went down' }); await ctx.books.settled(id)
  expect(log()[0].input).not.toContain('<conversation>')
  await ask(js('reply("ok")'))
  expect(log()[0].input).toContain('<conversation>\nPerson: "the reserve went down"\nYou: "No changes yet, which value?"\n</conversation>\n<request>\ndo it\n</request>')
})
