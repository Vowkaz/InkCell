import fastifyMultipart from '@fastify/multipart'
import fastifyStatic from '@fastify/static'
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify'
import { existsSync, mkdirSync } from 'node:fs'
import { join, parse, resolve } from 'node:path'
import { z } from 'zod'
import type { Author, Rect } from '../shared/types.ts'
import { Books, UserError } from './books.ts'
import { loginStatus, logOut } from './claude.ts'
import { isPdf, MAX_PDF_BYTES, MAX_PDFS, type Pdf } from './documents.ts'
import { exportCsv, exportXlsx, importCsv, importXlsx } from './files.ts'
import { SignIn } from './login.ts'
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

const PersonName = z.string().max(200).transform(s => s.replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, 40).trim())
const Secret = z.string().regex(/^[\w-]{16,64}$/)
const Watcher = z.object({ tab: Secret, key: Secret, name: PersonName.default('') })
/** Node reads headers as Latin-1, and most programs send UTF-8. */
function headerText(raw: string | string[] | undefined): string {
  const text = [raw ?? ''].flat()[0] ?? '', utf8 = Buffer.from(text, 'latin1').toString()
  return utf8.includes('\ufffd') ? text : utf8
}
/** A tab that says nothing for this long lost its connection without closing it, as a phone does out of range. */
const SILENCE = 100_000

// One line, because it goes to a program that reads line by line.
const Code = z.object({ code: z.string().trim().regex(/^[\x21-\x7e]{1,2000}$/) })
const readCode = (body: unknown) => { const x = Code.safeParse(body); if (!x.success) throw new UserError('That is not a sign-in code. Copy it again from the Claude page.'); return x.data.code }

/** Whether the person is at the computer that runs the app, and not on the network or behind a proxy. */
function isHere(req: FastifyRequest): boolean {
  const { host = '' } = req.headers
  const proxied = ['forwarded', 'x-forwarded-for', 'x-real-ip', 'via'].some(h => h in req.headers)
  return LOCAL.test(host) && /^(::1|(::ffff:)?127\.\d+\.\d+\.\d+)$/.test(req.socket.remoteAddress ?? '') && !proxied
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
const GUEST_WRITES = new Set(['POST /api/books', 'PATCH /api/books/:id', 'POST /api/import', 'PUT /api/books/:id/cell',
  ...['paste', 'clear', 'table', 'untable', 'sort', 'filter', 'resize', 'chart', 'chart/delete', 'revert', 'presence'].map(x => `POST /api/books/:id/${x}`)])

/** `allowed` are the other names or addresses this server may be reached by, without the port. `sharePort` is where others come in while the owner shares. */
export async function buildApp(dataDir: string, allowed: string[] = [], sharePort = 0): Promise<{ app: FastifyInstance; books: Books }> {
  const cwd = join(resolve(dataDir), 'claude')
  mkdirSync(cwd, { recursive: true })
  const store = new Store(join(resolve(dataDir), 'inkcell.db'))
  const app = Fastify({ bodyLimit: 20 * 1024 * 1024, forceCloseConnections: true })
  const books = new Books(store, cwd)
  /** The person behind a request, if its tab said who it is, or the agent, if it gave its name. */
  const by = (req: FastifyRequest) => {
    const tab = books.author(req.headers['x-inkcell-tab'])
    if (tab) return tab
    const name = PersonName.parse(headerText(req.headers['x-inkcell-agent']).slice(0, 200))
    return name ? books.agent(name) : undefined
  }
  const signIn = new SignIn(cwd)
  const share = new Share((req, res) => app.routing(req, res), sharePort)
  const isGuest = (req: FastifyRequest) => share.isGuest(req.raw)
  app.addHook('preClose', async () => { await Promise.all([share.stop(), books.shutdown(), signIn.cancel()]) })
  app.addHook('onClose', async () => { store.close() })

  // Only the expected addresses, and only this app's own page: blocks other websites from reaching it.
  // A firewall does not replace this, because those requests come from the person's own browser.
  app.addHook('onRequest', async (req, reply) => {
    const { origin, host = '' } = req.headers
    const sameSite = !origin || origin === `http://${host}`
    if (isGuest(req)) {
      const { here, pass } = share.known(req.raw)
      if (!here || !sameSite) return reply.code(403).send({ error: 'Not allowed.' })
      const url = req.routeOptions.url ?? ''
      if (url === '/join/:key') return
      if (!pass) return url.startsWith('/api/') ? reply.code(401).send({ error: 'This link no longer works. Ask for a new one.' }) : reply.code(401).type('text/plain; charset=utf-8').send('This InkCell link no longer works. Ask for a new one.')
      if (req.method !== 'GET' && req.method !== 'HEAD' && !GUEST_WRITES.has(`${req.method} ${url}`)) return reply.code(403).send({ error: 'Only the owner of this InkCell can do that.' })
      return
    }
    const known = LOCAL.test(host) || allowed.includes(host.replace(/:\d+$/, '').toLowerCase())
    if (!known || (origin && origin !== `http://${host}` && origin !== `https://${host}`)) return reply.code(403).send({ error: 'Not allowed.' })
  })
  app.setErrorHandler((e: Error & { statusCode?: number }, _req, reply) => {
    if (e instanceof z.ZodError) return reply.code(400).send({ error: 'The request was not valid.' })
    const status = e instanceof UserError ? e.status : (e.statusCode ?? 500)
    const ours = e instanceof UserError
    if (status >= 500 && !ours) console.error(e)
    return reply.code(status).send({ error: status >= 500 && !ours ? 'Something went wrong in the app.' : e.message })
  })

  await app.register(fastifyMultipart, { limits: { fileSize: 50 * 1024 * 1024, files: 1 } })

  app.get('/api/login', async req => {
    if (isGuest(req)) return { status: 'ready', local: false, guest: true, signIn: 'none' }
    const local = isHere(req)
    const now = local ? signIn.state() : { signIn: 'none' }
    const { status, account } = now.signIn === 'waiting' ? { status: 'signed-out' } as const : await loginStatus()
    // Others on the network do not get to know whose account it is.
    return { status, local, ...now, ...(local && account && { account }) }
  })
  // There is no sign-in to the app itself, so someone on the network could change whose Claude account it uses.
  const here = async (req: FastifyRequest) => { if (isGuest(req) || !isHere(req)) throw new UserError('Signing in only works on the computer that runs InkCell.', 403) }
  app.post('/api/login', { onRequest: here }, async () => ({ url: await signIn.start() }))
  app.post('/api/login/code', { onRequest: here }, async (req, reply) => { await signIn.code(readCode(req.body)); return reply.code(204).send() })
  app.delete('/api/login', { onRequest: here }, async (_req, reply) => { await signIn.cancel(); return reply.code(204).send() })
  app.post('/api/login/out', { onRequest: here }, async (_req, reply) => {
    await signIn.cancel()
    if (!await logOut()) throw new UserError('Could not sign out. Run `claude auth logout` in a terminal.', 502)
    return reply.code(204).send()
  })
  const owner = async (req: FastifyRequest) => { if (isGuest(req) || !isHere(req)) throw new UserError('Sharing only works on the computer that runs InkCell.', 403) }
  app.get('/api/share', { onRequest: owner }, async () => share.state())
  app.post('/api/share', { onRequest: owner }, async () => { await share.start(); return share.state() })
  app.put('/api/share', { onRequest: owner }, async () => { share.renew(); return share.state() })
  app.delete('/api/share', { onRequest: owner }, async () => { await share.stop(); return share.state() })
  app.get('/join/:key', async (req, reply) => {
    const cookie = isGuest(req) && share.enter((req.params as { key: string }).key)
    if (!cookie) return reply.code(404).type('text/plain; charset=utf-8').send('This InkCell link no longer works. Ask for a new one.')
    return reply.header('set-cookie', cookie).header('referrer-policy', 'no-referrer').header('cache-control', 'no-store').redirect('/', 303)
  })
  app.get('/api/books', async () => store.books())
  app.post('/api/books', async req => ({ id: books.create(Name.parse(req.body).name, Workbook.empty(), 'Created', [], by(req)) }))
  app.patch('/api/books/:id', async (req, reply) => { books.rename(Id.parse(req.params).id, Name.parse(req.body).name); return reply.code(204).send() })
  app.delete('/api/books/:id', async (req, reply) => { books.delete(Id.parse(req.params).id); return reply.code(204).send() })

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
    return { id: books.create(name.slice(0, 120) || 'Imported', made.snapshot, `Opened ${file.filename}`, made.warnings, by(req)) }
  })

  app.post('/api/pdfs', async req => {
    const { pdfs, fields } = await readForm(req)
    const { name, ...ask } = PdfBody.parse(fields)
    return { id: books.fromPdfs(name, pdfs, { ...ask, web: false, by: by(req) }) }
  })
  app.post('/api/books/:id/pdfs', async (req, reply) => {
    const { id } = Id.parse(req.params)
    books.assertIdle(id)
    const { pdfs, fields } = await readForm(req)
    const ask = AskBody.omit({ web: true }).parse({ ...fields, ...(typeof fields.selection === 'string' && { selection: json(fields.selection) }) })
    books.askPdfs(id, pdfs, { ...ask, web: false, by: by(req) })
    return reply.code(202).send()
  })
  app.post('/api/books/:id/continue', async (req, reply) => { books.goOn(Id.parse(req.params).id, by(req)); return reply.code(202).send() })

  app.get('/api/books/:id/export', async (req, reply) => {
    const { id } = Id.parse(req.params)
    const q = z.object({ format: z.enum(['xlsx', 'csv']), tab: z.string().optional() }).parse(req.query)
    const snap = books.snapshot(id)
    const name = store.book(id)!.name
    const tab = q.tab ?? snap.tabs[0].name
    if (!snap.tabs.some(t => t.name === tab)) throw new UserError('That tab does not exist.', 404)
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
  app.post('/api/books/:id/messages', async (req, reply) => { books.ask(Id.parse(req.params).id, { ...AskBody.parse(req.body), by: by(req) }); return reply.code(202).send() })
  app.post('/api/books/:id/cancel', async (req, reply) => { books.cancel(Id.parse(req.params).id); return reply.code(202).send() })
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
    books.presence(id, tab, name, at)
    return reply.code(204).send()
  })
  app.get('/api/books/:id/events', (req, reply) => {
    const { id } = Id.parse(req.params)
    const who = (req.query as { tab?: string }).tab === undefined ? undefined : Watcher.parse(req.query)
    books.state(id)
    reply.hijack()
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
    const mark = { at: Date.now() }
    if (who) heard.set(who.tab, mark)
    const stop = books.watch(id, e => reply.raw.write(`data: ${JSON.stringify(e)}\n\n`), who)
    const beat = setInterval(() => {
      // Whoever is still there connects again by itself.
      if (who && Date.now() - mark.at > SILENCE) reply.raw.destroy()
      else reply.raw.write(': ping\n\n')
    }, 25_000)
    reply.raw.on('close', () => { clearInterval(beat); stop(); if (who && heard.get(who.tab) === mark) heard.delete(who.tab) })
  })

  const dist = resolve(import.meta.dirname, '../dist')
  if (existsSync(dist)) await app.register(fastifyStatic, { root: dist })
  return { app, books }
}
