import fastifyMultipart from '@fastify/multipart'
import fastifyStatic from '@fastify/static'
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify'
import { existsSync, mkdirSync } from 'node:fs'
import { join, parse, resolve } from 'node:path'
import { z } from 'zod'
import type { Account, Author, LogEvent, Rect, Role, ServerEvent, SessionState } from '../shared/types.ts'
import { covers } from './access.ts'
import { type Accounts, accountId, authorOf, cleanName, sessionCookie, sessionOf } from './accounts.ts'
import { Books, UserError } from './books.ts'
import { loginStatus, logOut } from './claude.ts'
import { isPdf, MAX_PDF_BYTES, MAX_PDFS, type Pdf } from './documents.ts'
import { exportCsv, exportXlsx, importCsv, importXlsx } from './files.ts'
import { SignIn } from './login.ts'
import { type OwnClaude, OwnClaudes } from './own-claude.ts'
import { Share } from './share.ts'
import { Store } from './store.ts'
import { MAX_COLS, MAX_ROWS, Workbook } from './workbook.ts'

const MAX_PDFS_BYTES = 100 * 1024 * 1024
const LOCAL = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/
const n = z.coerce.number().int().min(0)
const Id = z.object({ id: z.coerce.number().int() })
const Name = z.object({ name: z.string().trim().min(1).max(120) })
const RectShape = z.object({ r1: n.max(MAX_ROWS - 1), c1: n.max(MAX_COLS - 1), r2: n.max(MAX_ROWS - 1), c2: n.max(MAX_COLS - 1) })
const Model = z.enum(['sonnet', 'opus', 'haiku']).default('sonnet')
const Wish = z.string().trim().min(1).max(20_000)
const PdfBody = Name.extend({ text: Wish, model: Model })
const AskBody = z.object({
  text: Wish,
  model: Model,
  selection: z.object({ tab: z.string(), range: RectShape }).optional(),
  web: z.boolean().default(false),
})

const PersonName = z.string().max(200).transform(cleanName)
const Secret = z.string().regex(/^[\w-]{16,64}$/)
const Watcher = z.object({ tab: Secret, key: Secret, name: PersonName.default('') })
/** Node reads headers as Latin-1, and most programs send UTF-8. */
function headerText(raw: string | string[] | undefined): string {
  const text = [raw ?? ''].flat()[0] ?? '', utf8 = Buffer.from(text, 'latin1').toString()
  return utf8.includes('\ufffd') ? text : utf8
}
const Password = z.string().max(200)
const AccountBody = z.object({ name: PersonName.refine(Boolean), kind: z.enum(['person', 'agent']), admin: z.boolean().default(false) }).refine(x => x.kind === 'person' || !x.admin)
/** A tab that says nothing for this long lost its connection without closing it, as a phone does out of range. */
const SILENCE = 100_000

// One line, because it goes to a program that reads line by line.
const Code = z.object({ code: z.string().trim().regex(/^[\x21-\x7e]{1,2000}$/) })
const readCode = (body: unknown) => { const x = Code.safeParse(body); if (!x.success) throw new UserError('That is not a sign-in code. Copy it again from the Claude page.'); return x.data.code }

const LOOPBACK = /^(::1|(::ffff:)?127\.\d+\.\d+\.\d+)$/
const isProxied = (req: FastifyRequest) => ['forwarded', 'x-forwarded-for', 'x-forwarded-proto', 'x-real-ip', 'via'].some(h => h in req.headers)
/** Whether passwords and keys could be read on the way: from another computer, unless a proxy here says that they came encrypted. */
const isExposed = (req: FastifyRequest) => !LOOPBACK.test(req.socket.remoteAddress ?? '')
  || ((isProxied(req) || !LOCAL.test(req.headers.host ?? '')) && req.headers['x-forwarded-proto'] !== 'https')

/** Whether the person is at the computer that runs the app, and not on the network or behind a proxy. */
function isHere(req: FastifyRequest): boolean {
  const { host = '' } = req.headers
  return LOCAL.test(host) && LOOPBACK.test(req.socket.remoteAddress ?? '') && !isProxied(req)
}

const json = (text: string): unknown => { try { return JSON.parse(text) } catch { throw new UserError('The request was not valid.') } }

/** The PDFs of a form, and its other fields. */
async function readForm(req: FastifyRequest): Promise<{ pdfs: Pdf[]; fields: Record<string, unknown> }> {
  const fields: Record<string, unknown> = {}
  const pdfs: Pdf[] = []
  let room = MAX_PDFS_BYTES
  try {
    for await (const part of req.parts({ limits: { files: MAX_PDFS, fileSize: MAX_PDF_BYTES } })) {
      if (part.type === 'field') { fields[part.fieldname] = part.value; continue }
      const file = part.filename.replace(/\s+/g, ' ').slice(0, 200)
      const data = await part.toBuffer().catch(e => { throw (e as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE' ? new UserError(`${file} is larger than ${MAX_PDF_BYTES / 1024 / 1024} MB.`, 413) : e })
      if (!isPdf(data)) throw new UserError(`${file} is not a PDF.`)
      if ((room -= data.length) < 0) throw new UserError(`These PDFs add up to more than ${MAX_PDFS_BYTES / 1024 / 1024} MB.`, 413)
      pdfs.push({ file, data })
    }
  } catch (e) { throw (e as { code?: string }).code === 'FST_FILES_LIMIT' ? new UserError(`Too many PDFs. The limit is ${MAX_PDFS} at a time.`, 413) : e }
  if (!pdfs.length) throw new UserError('No file was sent.')
  return { pdfs, fields }
}

/** What someone who came by a shared link can change. Anything new stays closed to them until it is listed here.
 * Requests to Claude spend the plan of the owner, and deleting a workbook cannot be undone. */
const GUEST_WRITES = new Set(['POST /api/books', 'PATCH /api/books/:id', 'POST /api/import', 'POST /api/pdfs', 'PUT /api/books/:id/cell',
  // With their own Claude account, never the owner's.
  'POST /api/login', 'POST /api/login/code', 'DELETE /api/login', 'POST /api/login/out',
  ...['paste', 'clear', 'table', 'untable', 'sort', 'filter', 'resize', 'chart', 'chart/delete', 'revert', 'presence', 'messages', 'pdfs', 'continue', 'cancel'].map(x => `POST /api/books/:id/${x}`)])

/** What does not need an account in team mode, because it is how people come in. */
const NO_ACCOUNT = new Set(['GET /api/session', 'POST /api/session', 'POST /api/invite', 'POST /api/link'])
/** What an account that is not of an administrator can do in team mode. Anything new stays closed to it until it is listed here. */
const MEMBER_ROUTES = new Set(['DELETE /api/session', 'PUT /api/session/password', 'GET /api/login', 'POST /api/login', 'POST /api/login/code', 'DELETE /api/login', 'POST /api/login/out',
  'GET /api/books', 'POST /api/books', 'POST /api/import', 'POST /api/pdfs'])
/** Asking Claude, with an account of one's own. An agent has none. */
const PEOPLE_ONLY = new Set(['POST /api/login', 'POST /api/login/code', 'DELETE /api/login', 'POST /api/login/out', 'POST /api/pdfs', ...['messages', 'pdfs', 'continue', 'cancel'].map(x => `POST /api/books/:id/${x}`)])
/** The same for a workbook, with the role that each needs in it. */
const BOOK_ROUTES = new Map<string, Role>([
  ...['GET /export', 'GET /cells', 'GET /charts', 'GET /values', 'GET /stats', 'GET /events', 'POST /presence'].map(x => [x, 'read'] as const),
  ...['PATCH ', 'PUT /cell', ...['paste', 'clear', 'table', 'untable', 'sort', 'filter', 'resize', 'chart', 'chart/delete', 'revert', 'messages', 'pdfs', 'continue', 'cancel'].map(x => `POST /${x}`)].map(x => [x, 'edit'] as const),
  ...['GET /access', 'PUT /access', 'PUT /link'].map(x => [x, 'manage'] as const),
].map(([x, role]) => [x.replace(' ', ' /api/books/:id'), role]))
/** What changes the content, so that what the workbook is for is checked again. */
const CONTENT = new Set(['PUT /api/books/:id/cell', ...['paste', 'clear', 'revert', 'messages', 'pdfs', 'continue'].map(x => `POST /api/books/:id/${x}`)])
/** These show nothing of what is inside, so they do not count as opening it. */
const OUTSIDE = new Set(['PATCH /api/books/:id', 'DELETE /api/books/:id', 'GET /api/books/:id/access', 'PUT /api/books/:id/access', 'PUT /api/books/:id/link'])
/** The log has one line for each account and workbook in this time, however much is read. */
const OPENING = 3_600_000
const routeOf = (req: FastifyRequest) => `${req.method === 'HEAD' ? 'GET' : req.method} ${req.routeOptions.url ?? ''}`

/** `allowed` are the other names or addresses this server may be reached by, without the port. `sharePort` is where others come in while the owner shares.
 * With `proxied`, a proxy on this computer says whose each request is. */
export async function buildApp(dataDir: string, allowed: string[] = [], sharePort = 0, proxied = false): Promise<{ app: FastifyInstance; books: Books; accounts: Accounts; routes: string[] }> {
  const cwd = join(resolve(dataDir), 'claude')
  mkdirSync(cwd, { recursive: true })
  const store = new Store(join(resolve(dataDir), 'inkcell.db'))
  const app = Fastify({ bodyLimit: 20 * 1024 * 1024, requestTimeout: 600_000, forceCloseConnections: true })
  const books = new Books(store, cwd)
  const { accounts, access, log } = store
  const routes: string[] = []
  app.addHook('onRoute', r => { routes.push(...[r.method].flat().filter(m => m !== 'HEAD').map(m => `${m} ${r.url}`)) })
  /** The account of a request in team mode. A key counts over a cookie, and a wrong one is not ignored. */
  const account = (req: FastifyRequest): Account | null => {
    const { authorization, cookie } = req.headers
    if (authorization !== undefined) return accounts.byKey(/^Bearer (\S+)$/i.exec(authorization)?.[1] ?? '')
    return accounts.bySession(sessionOf(cookie))
  }
  /** Who each request was let in as, in team mode. */
  const entered = new WeakMap<FastifyRequest, Account>()
  const eras = new WeakMap<FastifyRequest, number>()
  /** Whether the request could still come in as it did. A body or a stream can last much longer than the access. */
  const still = (req: FastifyRequest) => {
    const was = entered.get(req), now = was && account(req)
    return accounts.era() === eras.get(req) && (!was || (now?.id === was.id && now.admin === was.admin))
  }
  /** Why an account cannot use a route, if so. */
  const denied = (req: FastifyRequest, who: Account): UserError | null => {
    const route = routeOf(req), needs = BOOK_ROUTES.get(route)
    if (who.kind === 'agent' && PEOPLE_ONLY.has(route)) return new UserError('Only a person can ask Claude.', 403)
    if (who.admin || MEMBER_ROUTES.has(route) || NO_ACCOUNT.has(route)) return null
    if (!needs) return new UserError('Only an administrator can do that.', 403)
    const id = Id.safeParse(req.params), role = id.success ? access.role(id.data.id, who) : null
    // The same as for one that does not exist, so that trying numbers tells nothing.
    if (!role) return new UserError('This workbook does not exist.', 404)
    return covers(role, needs) ? null : new UserError(needs === 'manage' ? 'Only who manages this workbook can do that.' : 'You can only read this workbook.', 403)
  }
  const recheck = (req: FastifyRequest) => {
    if (!still(req)) throw new UserError('Sign in to InkCell first.', 401)
    const who = entered.get(req), no = who && denied(req, who)
    if (no) throw no
  }
  /** Ends the streams of who lost access, without waiting for the next event. */
  const streams = new Set<() => void>()
  /** Writes down what an account did. Personal mode has no log. */
  const note = (req: FastifyRequest, event: LogEvent, more: { book?: number; subject?: string; role?: Role | null } = {}) => {
    const who = entered.get(req)
    if (who) log.add(event, { ...more, who, book: more.book === undefined ? undefined : store.book(more.book) })
  }
  const opened = new Map<string, number>()
  const noteOpening = (req: FastifyRequest) => {
    const who = entered.get(req), id = Id.safeParse(req.params), now = Date.now()
    if (!who || req.method === 'HEAD' || !req.routeOptions.url?.startsWith('/api/books/:id') || OUTSIDE.has(routeOf(req)) || !id.success || !store.book(id.data.id)) return
    const key = `${who.id} ${id.data.id}`
    if (now - (opened.get(key) ?? -Infinity) < OPENING) return
    for (const [k, at] of opened) if (now - at >= OPENING) opened.delete(k)
    opened.set(key, now)
    note(req, 'opened', { book: id.data.id })
  }
  /** Bad keys, by address: a program that keeps trying gets one line in the log. */
  const badKeys = new Map<string, number>()
  const noteBadKey = (from: string) => {
    const now = Date.now()
    for (const [k, at] of badKeys) if (now - at >= OPENING) badKeys.delete(k)
    if (badKeys.has(from)) return
    badKeys.set(from, now)
    log.add('key-failed', { address: from })
  }
  /** In team mode, a new workbook is of who made it. */
  const own = (req: FastifyRequest, id: number) => {
    const who = entered.get(req)
    if (who && !who.admin) access.set(id, who, who.kind === 'agent' ? 'edit' : 'manage')
    checkAbout(req, id)
    return { id }
  }
  const me = (req: FastifyRequest) => { const a = entered.get(req); return a && authorOf(a) }
  const agentName = (req: FastifyRequest) => PersonName.parse(headerText(req.headers['x-inkcell-agent']).slice(0, 200))
  /** Only chooses what to show, so the label of an agent is enough outside team mode. */
  const isAgent = (req: FastifyRequest) => { const who = entered.get(req); return who ? who.kind === 'agent' : !!agentName(req) }
  /** The person behind a request, if its tab said who it is, or the agent, if it gave its name. */
  const by = (req: FastifyRequest) => {
    // Uploads are read by their routes, so this is the last moment before the change.
    recheck(req)
    const known = me(req)
    if (known) return known
    const tab = books.author(req.headers['x-inkcell-tab'])
    if (tab) return tab
    const name = agentName(req)
    return name ? books.agent(name) : undefined
  }
  const signIn = new SignIn(cwd)
  const guests = new OwnClaudes(join(resolve(dataDir), 'guests'), cwd), members = new OwnClaudes(join(resolve(dataDir), 'accounts'), cwd)
  /** A change of mode ends the sharing for good: the old link does not come back with the old mode. */
  let shareEra = accounts.era()
  const share = new Share((req, res) => app.routing(req, res), sharePort, {
    read: () => {
      const saved = store.share()
      if (!saved || (!accounts.on() && saved.era === accounts.era())) return saved
      store.setShare(null)
      return null
    },
    write: saved => store.setShare(saved && { ...saved, era: shareEra }),
  })
  const isGuest = (req: FastifyRequest) => share.isGuest(req.raw)
  /** Which guest is behind each request that came by the link. */
  const guestIds = new WeakMap<FastifyRequest, string>()
  /** Whose conversation a request belongs to, if it is not the owner's. */
  const chatOf = (req: FastifyRequest) => { const who = entered.get(req); return guestIds.get(req) ?? (who && accountId(who.id)) }
  const viewer = (req: FastifyRequest) => ({ chat: chatOf(req) ?? null, old: !!entered.get(req)?.admin })
  /** Everyone but the owner in personal mode asks with their own Claude account. */
  const claudesOf = (req: FastifyRequest) => (guestIds.has(req) ? guests : entered.get(req)?.kind === 'person' ? members : null)
  const claudeOf = (req: FastifyRequest): OwnClaude | undefined => claudesOf(req)?.get(chatOf(req)!)
  /** An agent of a team has no Claude account, and must not spend the owner's: what it changed is checked after the next change of a person. */
  const checkAbout = (req: FastifyRequest, id: number) => {
    const who = entered.get(req)
    if (who?.kind !== 'agent') books.abouts.soon(id, () => still(req) && !(who && denied(req, who)), claudeOf(req))
  }
  /** After the link stopped working: nothing of the guests goes on, and their accounts do not stay here. */
  const dismiss = async () => { await books.cancelGuests(); await guests.forgetAll() }
  app.addHook('preClose', async () => { await Promise.all([share.close(), books.shutdown(), signIn.cancel(), guests.cancel(), members.cancel()]) })
  app.addHook('onListen', async () => { await share.resume().catch((e: Error) => console.error(`Could not share again: ${e.message}`)); if (!store.share()) await dismiss() })
  app.addHook('onClose', async () => { store.close() })

  // Only the expected addresses, and only this app's own page: blocks other websites from reaching it.
  // A firewall does not replace this, because those requests come from the person's own browser.
  app.addHook('onRequest', async (req, reply) => {
    const { origin, host = '' } = req.headers
    const sameSite = !origin || origin === `http://${host}`
    const team = accounts.on()
    eras.set(req, accounts.era())
    if (isGuest(req)) {
      if (team || accounts.era() !== shareEra) return reply.code(403).send({ error: 'Sharing is off in team mode.' })
      const { here, guest } = share.known(req.raw)
      if (!here || !sameSite) return reply.code(403).send({ error: 'Not allowed.' })
      const url = req.routeOptions.url ?? ''
      if (url === '/join/:key') return
      if (!guest) return url.startsWith('/api/') ? reply.code(401).send({ error: 'This link no longer works. Ask for a new one.' }) : reply.code(401).type('text/plain; charset=utf-8').send('This InkCell link no longer works. Ask for a new one.')
      if (req.method !== 'GET' && req.method !== 'HEAD' && !GUEST_WRITES.has(`${req.method} ${url}`)) return reply.code(403).send({ error: 'Only the owner of this InkCell can do that.' })
      guestIds.set(req, guest)
      return
    }
    const known = LOCAL.test(host) || allowed.includes(host.replace(/:\d+$/, '').toLowerCase())
    if (!known || (origin && origin !== `http://${host}` && origin !== `https://${host}`)) return reply.code(403).send({ error: 'Not allowed.' })
    // The page itself has nothing of anyone, and it is where people sign in.
    const url = req.routeOptions.url ?? ''
    if (!team || !url.startsWith('/api/')) return
    reply.header('cache-control', 'no-store')
    if (isExposed(req)) throw new UserError('In team mode, other computers need HTTPS. Ask an administrator for the right address.', 403)
    const who = account(req)
    if (who) entered.set(req, who)
    if (!who && req.headers.authorization !== undefined) noteBadKey(address(req))
    if (NO_ACCOUNT.has(routeOf(req))) return
    if (!who) return reply.code(401).send({ error: 'Sign in to InkCell first.' })
    const no = denied(req, who)
    if (no) throw no
  })
  // Again once the body is here.
  app.addHook('preHandler', async req => { recheck(req); noteOpening(req) })
  app.addHook('onSend', async (req, reply) => {
    if (!CONTENT.has(routeOf(req)) || reply.statusCode >= 300) return
    const { id } = Id.parse(req.params)
    void books.settled(id).then(() => checkAbout(req, id))
  })
  app.addHook('onResponse', async req => { if (req.method !== 'GET' && /^\/api\/(session|team|invite|accounts|link|books\/:id\/(access|link))/.test(req.routeOptions.url ?? '')) for (const check of streams) check() })
  app.setErrorHandler((e: Error & { statusCode?: number }, _req, reply) => {
    if (e instanceof z.ZodError) return reply.code(400).send({ error: 'The request was not valid.' })
    const status = e instanceof UserError ? e.status : (e.statusCode ?? 500)
    const ours = e instanceof UserError
    if (status >= 500 && !ours) console.error(e)
    return reply.code(status).send({ error: status >= 500 && !ours ? 'Something went wrong in the app.' : e.message })
  })

  await app.register(fastifyMultipart, { limits: { fileSize: 50 * 1024 * 1024, files: 1 } })

  const state = (who: Account | null): SessionState => ({ team: accounts.on(), account: who })
  const teamOnly = async () => { if (!accounts.on()) throw new UserError('Team mode is off.', 404) }
  /** Behind a proxy on this computer, everyone has its address, and it says whose it was. */
  const address = (req: FastifyRequest) => {
    const from = req.socket.remoteAddress ?? '', last = [req.headers['x-forwarded-for'] ?? ''].flat().at(-1)!.split(',').at(-1)!.trim()
    return (proxied && LOOPBACK.test(from) && last.slice(0, 64)) || from
  }
  const enter = (req: FastifyRequest, reply: FastifyReply, token: string) => {
    const secure = !!req.headers.origin?.startsWith('https://') || req.headers['x-forwarded-proto'] === 'https'
    return reply.header('set-cookie', sessionCookie(token, secure))
  }
  app.get('/api/session', async req => state(entered.get(req) ?? null))
  app.post('/api/session', { onRequest: teamOnly }, async (req, reply) => {
    const b = z.object({ name: z.string().max(200), password: Password }).parse(req.body)
    const token = await accounts.signIn(b.name, b.password, address(req))
    enter(req, reply, token)
    return state(accounts.bySession(token))
  })
  app.delete('/api/session', { onRequest: teamOnly }, async (req, reply) => { if (accounts.signOut(sessionOf(req.headers.cookie))) note(req, 'signed-out'); return enter(req, reply, '').code(204).send() })
  app.put('/api/session/password', { onRequest: teamOnly }, async (req, reply) => {
    const b = z.object({ old: Password, password: Password }).parse(req.body)
    await accounts.changePassword(entered.get(req)!, b.old, b.password, address(req), sessionOf(req.headers.cookie))
    return reply.code(204).send()
  })
  app.post('/api/invite', { onRequest: teamOnly }, async (req, reply) => {
    const b = z.object({ code: z.string().max(200), password: Password }).parse(req.body)
    const token = await accounts.accept(b.code.trim(), b.password)
    enter(req, reply, token)
    return state(accounts.bySession(token))
  })
  app.get('/api/accounts', { onRequest: teamOnly }, async () => accounts.list())
  app.post('/api/accounts', { onRequest: teamOnly }, async req => { const b = AccountBody.parse(req.body), made = accounts.add(b.name, b.kind, b.admin); note(req, 'account-added', { subject: b.name, ...(b.admin && { role: 'manage' }) }); return made })
  app.post('/api/accounts/:id/renew', { onRequest: teamOnly }, async req => { const made = accounts.renew(Id.parse(req.params).id); note(req, 'account-renewed', { subject: accounts.get(made.id).name }); return made })
  app.delete('/api/accounts/:id', { onRequest: teamOnly }, async (req, reply) => { const { id } = Id.parse(req.params); accounts.cancel(id); note(req, 'account-cancelled', { subject: accounts.get(id).name }); await books.cancelBy(accountId(id)); await members.forget(accountId(id)); return reply.code(204).send() })

  app.get('/api/log', { onRequest: teamOnly }, async req => {
    const q = z.object({ before: z.coerce.number().int().default(Number.MAX_SAFE_INTEGER), limit: z.coerce.number().int().min(1).max(500).default(200) }).parse(req.query)
    return log.list(q.before, q.limit)
  })
  /** The number of a workbook that exists. Administrators get here without anyone checking. */
  const real = (req: FastifyRequest) => { const { id } = Id.parse(req.params); if (!store.book(id)) throw new UserError('This workbook does not exist.', 404); return id }
  app.get('/api/books/:id/access', { onRequest: teamOnly }, async req => access.state(real(req), accounts.list()))
  app.put('/api/books/:id/link', { onRequest: teamOnly }, async (req, reply) => {
    const b = z.object({ role: z.enum(['read', 'edit']).nullable(), renew: z.boolean().default(false) }).parse(req.body), book = real(req)
    access.setLink(book, b.role, b.renew)
    note(req, 'link', { book, role: b.role })
    return reply.code(204).send()
  })
  /** Opens the workbook of a link to the account that is in, or to a new one. */
  app.post('/api/link', { onRequest: teamOnly }, async (req, reply) => {
    const b = z.object({ code: z.string().max(200), name: PersonName.optional(), password: Password.optional() }).parse(req.body), who = entered.get(req)
    if (who?.kind === 'agent') throw new UserError('Only a person can open a link.', 403)
    const follow = (who: Account) => { const { book, gained } = access.follow(b.code, who); if (gained) log.add('linked', { who, book: store.book(book) }); return book }
    if (who) return { book: follow(who), session: state(who) }
    let { book } = access.follow(b.code)
    if (!b.name || b.password === undefined) throw new UserError('Sign in to InkCell first.', 401)
    const token = await accounts.join(b.name, b.password, who => {
      if (!still(req)) throw new UserError('Sign in to InkCell first.', 401)
      book = follow(who)
    })
    enter(req, reply, token)
    return { book, session: state(accounts.bySession(token)) }
  })
  app.put('/api/books/:id/access', { onRequest: teamOnly }, async (req, reply) => {
    const book = real(req), b = z.object({ account: z.union([z.literal('team'), z.number().int().min(1)]), role: z.enum(['read', 'edit', 'manage']).nullable() }).parse(req.body)
    const whom = b.account === 'team' ? 'team' : accounts.get(b.account)
    if (whom !== 'team' && whom.status === 'cancelled') throw new UserError('This account does not exist.', 404)
    if (access.set(book, whom, b.role)) note(req, 'access', { book, role: b.role, ...(whom !== 'team' && { subject: whom.name }) })
    // What someone asked does not go into a workbook they can no longer edit.
    const asking = books.asking(book), who = accounts.list().find(a => accountId(a.id) === asking), can = who && access.role(book, who)
    if (who && !(can && covers(can, 'edit'))) await books.cancelBy(accountId(who.id))
    return reply.code(204).send()
  })

  // The mode changes only at this computer. On needs an administrator from before, if there is one, and off always needs the password again.
  const atHome = async (req: FastifyRequest) => { if (isGuest(req) || !isHere(req)) throw new UserError('Team mode only changes on the computer that runs InkCell.', 403) }
  app.get('/api/team', { onRequest: atHome }, async () => ({ known: accounts.hasAdmin() }))
  app.post('/api/team', { onRequest: atHome }, async (req, reply) => {
    const b = z.object({ name: PersonName.refine(Boolean), password: Password }).parse(req.body)
    const token = await accounts.turnOnAs(b.name, b.password, address(req))
    enter(req, reply, token)
    await share.stop()
    await dismiss()
    return state(accounts.bySession(token))
  })
  app.post('/api/team/off', { onRequest: [atHome, teamOnly] }, async (req, reply) => {
    const b = z.object({ password: Password }).parse(req.body)
    await accounts.turnOffAs(entered.get(req)!, b.password, address(req))
    enter(req, reply, '')
    return state(null)
  })
  app.get('/api/login', async req => {
    // Only administrators ask Claude in team mode, so for the others it is as for a guest.
    const mine = claudeOf(req)
    if (mine) {
      const now = signInOf(req).state()
      const { status, account } = now.signIn === 'waiting' ? { status: 'signed-out' } as const : await loginStatus(mine.home)
      return { status, local: false, ...(!entered.get(req)?.admin && { guest: true }), own: true, ...now, ...(account && { account }) }
    }
    if (entered.has(req)) return { status: 'ready', local: false, guest: true, signIn: 'none' }
    const local = isHere(req)
    const now = local ? signIn.state() : { signIn: 'none' }
    const { status, account } = now.signIn === 'waiting' ? { status: 'signed-out' } as const : await loginStatus()
    // Others on the network do not get to know whose account it is.
    return { status, local, ...now, ...(local && account && { account }) }
  })
  // Without team mode there is no sign-in to the app itself, so someone on the network could change whose Claude account it uses.
  // Everyone else only reaches their own.
  const here = async (req: FastifyRequest) => { if (!claudesOf(req) && !isHere(req)) throw new UserError('Signing in only works on the computer that runs InkCell.', 403) }
  const signInOf = (req: FastifyRequest) => claudesOf(req)?.signIn(chatOf(req)!) ?? signIn
  app.post('/api/login', { onRequest: here }, async req => {
    const { console } = z.object({ console: z.boolean().default(false) }).parse(req.body ?? {})
    return { url: await signInOf(req).start(console && !!claudesOf(req)) }
  })
  app.post('/api/login/code', { onRequest: here }, async (req, reply) => { await signInOf(req).code(readCode(req.body)); return reply.code(204).send() })
  app.delete('/api/login', { onRequest: here }, async (req, reply) => { await signInOf(req).cancel(); return reply.code(204).send() })
  app.post('/api/login/out', { onRequest: here }, async (req, reply) => {
    await signInOf(req).cancel()
    if (!await logOut(claudeOf(req)?.home)) throw new UserError('Could not sign out. Run `claude auth logout` in a terminal.', 502)
    return reply.code(204).send()
  })
  const owner = async (req: FastifyRequest) => { if (accounts.on()) throw new UserError('Sharing is off in team mode.', 403)
    if (isGuest(req) || !isHere(req)) throw new UserError('Sharing only works on the computer that runs InkCell.', 403)
    const era = accounts.era()
    if (era !== shareEra) { await share.stop(); await dismiss(); shareEra = era }
  }
  app.get('/api/share', { onRequest: owner }, async () => share.state())
  app.post('/api/share', { onRequest: owner }, async () => { await share.start(); return share.state() })
  app.put('/api/share', { onRequest: owner }, async () => { share.renew(); await dismiss(); return share.state() })
  app.delete('/api/share', { onRequest: owner }, async () => { await share.stop(); await dismiss(); return share.state() })
  app.get('/join/:key', async (req, reply) => {
    const cookie = isGuest(req) && share.enter((req.params as { key: string }).key, req.headers.cookie)
    if (!cookie) return reply.code(404).type('text/plain; charset=utf-8').send('This InkCell link no longer works. Ask for a new one.')
    return reply.header('set-cookie', cookie).header('referrer-policy', 'no-referrer').header('cache-control', 'no-store').redirect('/', 303)
  })
  app.get('/api/books', async req => {
    const who = entered.get(req), all = isAgent(req) ? store.books().map(b => ({ ...b, ...store.about(b.id) })) : store.books()
    return who ? all.flatMap(b => { const role = access.role(b.id, who); return role ? [{ ...b, role }] : [] }) : all
  })
  app.post('/api/books', async req => own(req, books.create(Name.parse(req.body).name, Workbook.empty(), 'Created', [], by(req))))
  app.patch('/api/books/:id', async (req, reply) => { const { id } = Id.parse(req.params), old = store.book(id)?.name; const { name } = Name.parse(req.body); books.rename(id, name); if (name !== old) note(req, 'renamed', { book: id, subject: old }); return reply.code(204).send() })
  app.delete('/api/books/:id', async (req, reply) => {
    const { id } = Id.parse(req.params), book = store.book(id), who = entered.get(req)
    books.delete(id)
    // Its number may be used again.
    for (const key of opened.keys()) if (key.endsWith(` ${id}`)) opened.delete(key)
    if (who) log.add('deleted', { who, book })
    return reply.code(204).send() })

  app.post('/api/import', async req => {
    const file = await req.file()
    if (!file) throw new UserError('No file was sent.')
    const data = await file.toBuffer()
    const { name, ext } = parse(file.filename)
    let made
    try {
      if (ext.toLowerCase() === '.xlsx') made = await importXlsx(data)
      else if (['.csv', '.tsv', '.txt'].includes(ext.toLowerCase())) made = importCsv(data, name)
    } catch (e) { throw new UserError((e as Error).message) }
    if (!made) throw new UserError('Only .xlsx, .csv and .pdf files can be opened.')
    return own(req, books.create(name.slice(0, 120) || 'Imported', made.snapshot, `Opened ${file.filename}`, made.warnings, by(req), chatOf(req)))
  })

  app.post('/api/pdfs', async req => {
    const { pdfs, fields } = await readForm(req)
    const { name, ...ask } = PdfBody.parse(fields)
    return own(req, books.fromPdfs(name, pdfs, { ...ask, web: false, by: by(req), own: claudeOf(req) }))
  })
  app.post('/api/books/:id/pdfs', async (req, reply) => {
    const { id } = Id.parse(req.params)
    books.assertIdle(id)
    const { pdfs, fields } = await readForm(req)
    const ask = AskBody.omit({ web: true }).parse({ ...fields, ...(typeof fields.selection === 'string' && { selection: json(fields.selection) }) })
    books.askPdfs(id, pdfs, { ...ask, web: false, by: by(req), own: claudeOf(req) })
    return reply.code(202).send()
  })
  app.post('/api/books/:id/continue', async (req, reply) => { books.goOn(Id.parse(req.params).id, by(req), claudeOf(req)); return reply.code(202).send() })

  app.get('/api/books/:id/export', async (req, reply) => {
    const { id } = Id.parse(req.params)
    const q = z.object({ format: z.enum(['xlsx', 'csv']), tab: z.string().optional() }).parse(req.query)
    const snap = books.snapshot(id)
    const name = store.book(id)!.name
    const tab = q.tab ?? snap.tabs[0].name
    if (!snap.tabs.some(t => t.name === tab)) throw new UserError('That tab does not exist.', 404)
    if (req.method !== 'HEAD') note(req, 'exported', { book: id })
    const file = q.format === 'xlsx' ? `${name}.xlsx` : `${name} - ${tab}.csv`
    reply.header('content-disposition', `attachment; filename="sheet.${q.format}"; filename*=UTF-8''${encodeURIComponent(file).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16)}`)}`)
    if (q.format === 'csv') return reply.type('text/csv; charset=utf-8').send(exportCsv(snap, tab))
    return reply.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(await exportXlsx(snap))
  })

  app.get('/api/books/:id/cells', async req => {
    const q = RectShape.extend({ tab: z.string() }).parse(req.query)
    const x: Rect = q
    if (x.r2 < x.r1 || x.c2 < x.c1 || (x.r2 - x.r1 + 1) * (x.c2 - x.c1 + 1) > 50_000) throw new UserError('That range is not valid.')
    try { return books.cells(Id.parse(req.params).id, q.tab, x) } catch (e) { throw e instanceof UserError ? e : new UserError((e as Error).message, 404) }
  })

  app.put('/api/books/:id/cell', async (req, reply) => {
    const b = z.object({ tab: z.string(), r: n, c: n, text: z.string().max(32_767) }).parse(req.body)
    const { id } = Id.parse(req.params)
    try { books.setCell(id, b.tab, b.r, b.c, b.text, by(req)) } catch (e) { throw e instanceof UserError ? e : new UserError((e as Error).message) }
    return reply.code(204).send()
  })
  app.post('/api/books/:id/paste', async (req, reply) => {
    const b = z.object({ tab: z.string(), r: n, c: n, rows: z.array(z.array(z.string().max(32_767)).min(1)).min(1) }).parse(req.body)
    const { id } = Id.parse(req.params)
    try { books.paste(id, b.tab, b.r, b.c, b.rows, by(req)) } catch (e) { throw e instanceof UserError ? e : new UserError((e as Error).message) }
    return reply.code(204).send()
  })
  app.post('/api/books/:id/clear', async (req, reply) => {
    const b = z.object({ tab: z.string(), range: RectShape }).parse(req.body)
    const { id } = Id.parse(req.params)
    try { books.clear(id, b.tab, b.range, by(req)) } catch (e) { throw e instanceof UserError ? e : new UserError((e as Error).message) }
    return reply.code(204).send()
  })
  /** What the person does to a table. The model explains what is wrong with a request, such as a column outside it. */
  const change = (path: string, run: (id: number, body: unknown, by?: Author) => void) => app.post(`/api/books/:id/${path}`, async (req, reply) => {
    const { id } = Id.parse(req.params)
    try { run(id, req.body, by(req)) } catch (e) { throw e instanceof UserError || e instanceof z.ZodError ? e : new UserError((e as Error).message) }
    return reply.code(204).send()
  })
  /** Any row of the table tells it from others in the tab. */
  const Column = z.object({ tab: z.string(), r: n, c: n.max(MAX_COLS - 1) })
  change('table', (id, body, by) => { const b = z.object({ tab: z.string(), range: RectShape }).parse(body); books.table(id, b.tab, b.range, by) })
  change('untable', (id, body, by) => { const b = z.object({ tab: z.string(), range: RectShape }).parse(body); books.untable(id, b.tab, b.range, by) })
  change('sort', (id, body, by) => { const b = Column.extend({ descending: z.boolean() }).parse(body); books.sort(id, b.tab, b.r, b.c, b.descending, by) })
  change('filter', (id, body, by) => {
    const b = Column.extend({ filter: z.object({ keep: z.boolean(), values: z.array(z.string().max(32_767)).max(MAX_ROWS) }).nullable() }).parse(body)
    books.filter(id, b.tab, b.r, b.c, b.filter, by)
  })
  change('resize', (id, body, by) => {
    const b = z.object({ tab: z.string(), axis: z.enum(['rows', 'columns']), from: n, to: n, px: z.number().positive() }).refine(x => x.to >= x.from).parse(body)
    books.resize(id, b.tab, b.axis, b.from, b.to, b.px, by)
  })
  const ChartId = z.object({ tab: z.string(), chart: z.number().int() })
  change('chart', (id, body, by) => {
    const px = z.number().min(0).max(4000)
    const b = ChartId.extend({ at: z.object({ r: n, c: n, dx: px, dy: px, w: px, h: px }) }).parse(body)
    books.placeChart(id, b.tab, b.chart, b.at, by)
  })
  change('chart/delete', (id, body, by) => { const b = ChartId.parse(body); books.removeChart(id, b.tab, b.chart, by) })
  app.get('/api/books/:id/charts', async req => {
    const { tab } = z.object({ tab: z.string() }).parse(req.query)
    try { return books.charts(Id.parse(req.params).id, tab) } catch (e) { throw e instanceof UserError ? e : new UserError((e as Error).message, 404) }
  })
  app.get('/api/books/:id/values', async req => {
    const q = Column.extend({ q: z.string().max(200).default('') }).parse(req.query)
    try { return books.values(Id.parse(req.params).id, q.tab, q.r, q.c, q.q) } catch (e) { throw e instanceof UserError ? e : new UserError((e as Error).message, 404) }
  })
  app.get('/api/books/:id/stats', async req => {
    const { tab, ...x } = RectShape.extend({ tab: z.string() }).parse(req.query)
    if (x.r2 < x.r1 || x.c2 < x.c1) throw new UserError('That range is not valid.')
    try { return books.stats(Id.parse(req.params).id, tab, x) } catch (e) { throw e instanceof UserError ? e : new UserError((e as Error).message, 404) }
  })
  app.post('/api/books/:id/messages', async (req, reply) => { books.ask(Id.parse(req.params).id, { ...AskBody.parse(req.body), by: by(req), own: claudeOf(req) }); return reply.code(202).send() })
  app.post('/api/books/:id/cancel', async (req, reply) => { books.cancel(Id.parse(req.params).id, entered.get(req)?.admin ? undefined : chatOf(req)); return reply.code(202).send() })
  app.post('/api/books/:id/revert', async (req, reply) => {
    const b = z.object({ revision: z.number().int(), seen: z.number().int().optional() }).parse(req.body)
    books.revert(Id.parse(req.params).id, b.revision, b.seen, by(req))
    return reply.code(204).send()
  })

  /** When each tab last said something, by its secret. */
  const heard = new Map<string, { at: number }>()
  app.post('/api/books/:id/presence', async (req, reply) => {
    const { id } = Id.parse(req.params)
    const { name, at } = z.object({ name: PersonName, at: z.object({ tab: z.string().max(200), range: RectShape }).optional() }).parse(req.body)
    const tab = Secret.parse(req.headers['x-inkcell-tab'])
    const mark = heard.get(tab)
    if (mark) mark.at = Date.now()
    books.presence(id, tab, name, at, me(req))
    return reply.code(204).send()
  })
  app.get('/api/books/:id/events', (req, reply) => {
    const { id } = Id.parse(req.params)
    const who = (req.query as { tab?: string }).tab === undefined ? undefined : { ...Watcher.parse(req.query), account: me(req) }
    // Connections also close after the database, when the app stops.
    const inside = () => { if (!store.isOpen || !still(req)) return false; const who = entered.get(req); return !who || !denied(req, who) }
    /** Deleting takes the roles away first, and this says nothing of the workbook. */
    const hears = (e: ServerEvent) => (e.type === 'gone' ? store.isOpen && still(req) : inside())
    let role: Role | null = null
    /** Also after a change of access: the page shows what the person can do. */
    const check = () => {
      if (!inside()) return void reply.raw.destroy()
      const who = entered.get(req), now = who ? access.role(id, who) : null
      if (now && now !== role) reply.raw.write(`data: ${JSON.stringify({ type: 'role', role: now } satisfies ServerEvent)}\n\n`)
      role = now
    }
    books.state(id)
    reply.hijack()
    streams.add(check)
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
    const mark = { at: Date.now() }
    if (who) heard.set(who.tab, mark)
    check()
    const stop = books.watch(id, e => { if (hears(e)) reply.raw.write(`data: ${JSON.stringify(e)}\n\n`); else reply.raw.destroy() }, who, viewer(req))
    const beat = setInterval(() => {
      // Whoever is still there connects again by itself.
      if ((who && Date.now() - mark.at > SILENCE) || !inside()) reply.raw.destroy()
      else reply.raw.write(': ping\n\n')
    }, 25_000)
    reply.raw.on('close', () => { streams.delete(check); clearInterval(beat); stop(); if (who && heard.get(who.tab) === mark) heard.delete(who.tab) })
  })

  const dist = resolve(import.meta.dirname, '../dist')
  if (existsSync(dist)) await app.register(fastifyStatic, { root: dist })
  return { app, books, accounts, routes }
}
