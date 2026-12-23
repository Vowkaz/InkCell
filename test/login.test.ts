import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { buildApp } from '../server/app.ts'
import { signInLink } from '../server/login.ts'

let dir: string, app: Awaited<ReturnType<typeof buildApp>>['app']
const link = 'https://claude.ai/oauth/authorize?code=true&state=fake'
const call = (method: 'GET' | 'POST' | 'DELETE', url = '', payload?: object, more: object = {}) => app.inject({ method, url: `/api/login${url}`, payload, ...more })
const account = { email: 'ana@example.com', plan: 'max' }
const look = async () => (await call('GET')).json()

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'inkcell-login-'))
  process.env.INKCELL_CLAUDE_BIN = resolve('test/fake-claude.mjs')
  process.env.FAKE_LOGIN = join(dir, 'signed-in');
  ({ app } = await buildApp(dir, ['192.168.0.10']))
})
afterEach(async () => { await app.close(); delete process.env.FAKE_LOGIN; rmSync(dir, { recursive: true, force: true }) })

it('signs in with the code that Claude shows', async () => {
  expect(await look()).toEqual({ status: 'signed-out', local: true, signIn: 'none' })
  expect((await call('POST')).json()).toEqual({ url: link })
  expect(await look()).toEqual({ status: 'signed-out', local: true, signIn: 'waiting', url: link })
  expect((await call('POST', '/code', { code: ' good#code\n' })).statusCode).toBe(204)
  expect(await look()).toEqual({ status: 'ready', local: true, signIn: 'done', account })
})

it('notices a sign-in finished in the browser, without a code', async () => {
  await call('POST')
  writeFileSync(join(dir, 'signed-in.browser'), '')
  await expect.poll(look, { timeout: 5000 }).toEqual({ status: 'ready', local: true, signIn: 'done', account })
})

it('says when the code is wrong, and starts over with a new link', async () => {
  await call('POST')
  const wrong = await call('POST', '/code', { code: 'bad#code' })
  expect(wrong.statusCode).toBe(400)
  expect(wrong.json().error).toBe('That code did not work. Sign in again to get a new one.')
  expect(await look()).toEqual({ status: 'signed-out', local: true, signIn: 'failed' })
  expect((await call('POST', '/code', { code: 'good#code' })).json().error).toBe('This sign-in is over. Start again.')
  await call('POST')
  expect((await call('POST', '/code', { code: 'good#code' })).statusCode).toBe(204)
})

it('keeps one sign-in when asked twice, and can be cancelled', async () => {
  const both = await Promise.all([call('POST'), call('POST')])
  expect(both.map(r => r.json())).toEqual([{ url: link }, { url: link }])
  expect((await call('DELETE')).statusCode).toBe(204)
  expect(await look()).toEqual({ status: 'signed-out', local: true, signIn: 'none' })
})

it('does not call a code wrong when the person cancels', async () => {
  await call('POST')
  const sent = call('POST', '/code', { code: 'slow#code' })
  await new Promise(r => setTimeout(r, 50))
  await call('DELETE')
  expect((await sent).statusCode).toBe(204)
  expect((await look()).signIn).toBe('none')
})

it('gives a new link while the cancelled sign-in is still closing', async () => {
  await call('POST')
  const [, again] = await Promise.all([call('DELETE'), call('POST')])
  expect(again.json()).toEqual({ url: link })
  expect((await look()).signIn).toBe('waiting')
})

it('refuses what cannot be a code, and keeps waiting', async () => {
  await call('POST')
  for (const code of ['good#code\nmore', 'two words', '']) expect((await call('POST', '/code', { code })).json().error).toBe('That is not a sign-in code. Copy it again from the Claude page.')
  expect((await look()).signIn).toBe('waiting')
})

it('only signs in from this computer, and never shows the link to others', async () => {
  await call('POST')
  const others = [{ headers: { host: '192.168.0.10:4680' } }, { remoteAddress: '192.168.0.7' }, { headers: { 'x-forwarded-for': '192.168.0.7' } }, { headers: { forwarded: 'for=192.168.0.7' } }, { headers: { 'x-real-ip': '192.168.0.7' } }, { headers: { via: '1.1 proxy' } }]
  for (const from of others) {
    expect((await call('GET', '', undefined, from)).json()).toEqual({ status: 'signed-out', local: false, signIn: 'none' })
    for (const r of [await call('POST', '', undefined, from), await call('POST', '/code', { code: 'good#code' }, from), await call('DELETE', '', undefined, from)]) expect(r.statusCode).toBe(403)
  }
  expect((await look()).signIn).toBe('waiting')
})

it('signs out', async () => {
  writeFileSync(join(dir, 'signed-in'), '')
  expect(await look()).toEqual({ status: 'ready', local: true, signIn: 'none', account })
  expect((await call('POST', '/out')).statusCode).toBe(204)
  expect(await look()).toEqual({ status: 'signed-out', local: true, signIn: 'none' })
})

it('says when it could not sign out', async () => {
  writeFileSync(join(dir, 'signed-in'), ''); writeFileSync(join(dir, 'signed-in.stuck'), '')
  expect((await call('POST', '/out')).json().error).toBe('Could not sign out. Run `claude auth logout` in a terminal.')
})

it('keeps the account when changing it is cancelled', async () => {
  writeFileSync(join(dir, 'signed-in'), '')
  await call('POST'); await call('DELETE')
  expect(await look()).toEqual({ status: 'ready', local: true, signIn: 'none', account })
})

it('shows the account and signs out only on this computer', async () => {
  writeFileSync(join(dir, 'signed-in'), '')
  const from = { headers: { host: '192.168.0.10:4680' } }
  expect((await call('GET', '', undefined, from)).json()).toEqual({ status: 'ready', local: false, signIn: 'none' })
  expect((await call('POST', '/out', undefined, from)).statusCode).toBe(403)
  expect((await look()).status).toBe('ready')
})

it('says when Claude Code is not installed', async () => {
  process.env.INKCELL_CLAUDE_BIN = join(dir, 'nothing')
  expect((await call('POST')).json().error).toMatch(/^Claude Code was not found\./)
})

it('takes only a whole link to Anthropic', () => {
  expect(signInLink('visit: https://claude.ai/oauth/auth')).toBeNull()
  expect(signInLink('visit: https://claude.com/cai/oauth/authorize?a=1\n')).toBe('https://claude.com/cai/oauth/authorize?a=1')
  expect(signInLink('visit: https://claude.ai.evil.com/oauth/authorize\n')).toBeNull()
  expect(signInLink('visit: http://claude.ai/oauth/authorize\n')).toBeNull()
})
