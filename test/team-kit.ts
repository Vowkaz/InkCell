import { mkdtempSync, rmSync } from 'node:fs'
import { get, request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, vi } from 'vitest'
import { buildApp } from '../server/app.ts'
import type { Role, ServerEvent } from '../shared/types.ts'

/** What the tests of team mode share. Importing it starts an app, with one workbook, for each test. */
export let dir: string, ctx: Awaited<ReturnType<typeof buildApp>>, id: number, base: string
export const PASSWORD = 'correct horse battery'
export const call = (method: string, url: string, body?: object, headers: Record<string, string> = {}, at = base) => fetch(at + url, {
  method, redirect: 'manual', headers: { ...(body && { 'content-type': 'application/json' }), ...headers }, ...(body && { body: JSON.stringify(body) }) })
export const cookieOf = (res: Response) => ({ cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' })
export const accept = (code: string, password = PASSWORD) => call('POST', '/api/invite', { code, password })
export const signIn = (name: string, password = PASSWORD, headers = {}) => call('POST', '/api/session', { name, password }, headers)
export const write = (headers: Record<string, string>, text = '1') => call('PUT', `/api/books/${id}/cell`, { tab: 'Sheet1', r: 0, c: 0, text }, headers)
export const revisions = () => ctx.books.state(id).revisions

/** Turns team mode on, with Ana as administrator. */
export async function team() { return cookieOf(await accept(ctx.accounts.turnOn('Ana')!.invite)) }
export async function add(admin: Record<string, string>, body: object) { return await (await call('POST', '/api/accounts', body, admin)).json() as { id: number; invite: string; key: string } }
export async function member(admin: Record<string, string>, name = 'Bia', role: Role | null = 'edit') {
  const made = await add(admin, { name, kind: 'person' })
  if (role) ctx.books.store.access.set(id, made.id, role)
  return { id: made.id, headers: cookieOf(await accept(made.invite)) }
}
export async function agent(admin: Record<string, string>, name = 'Sales', role: Role | null = 'edit') {
  const made = await add(admin, { name, kind: 'agent' })
  if (role) ctx.books.store.access.set(id, made.id, role)
  return { ...made, headers: { authorization: `Bearer ${made.key}` } }
}

const open: { close: () => void }[] = []
export function watch(headers: Record<string, string>, query: Record<string, string> = {}, at = base) {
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

/** A change whose body only arrives when told, as a slow upload does. */
export async function held(headers: Record<string, string>, during: () => Promise<unknown>, method = 'PUT', path = `/api/books/${id}/cell`, body = JSON.stringify({ tab: 'Sheet1', r: 0, c: 0, text: 'late' })) {
  const res = new Promise<number>((done, fail) => {
    const req = request(base + path, { method, agent: false, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...headers } }, r => { r.resume(); done(r.statusCode!) })
    req.on('error', fail)
    req.write(body.slice(0, 5))
    void new Promise(r => setTimeout(r, 100)).then(during).then(() => req.end(body.slice(5)), fail)
  })
  return res
}
