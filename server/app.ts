import fastifyMultipart from '@fastify/multipart'
import fastifyStatic from '@fastify/static'
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify'
import { existsSync, mkdirSync } from 'node:fs'
import { join, parse, resolve } from 'node:path'
import { z } from 'zod'
import type { Rect } from '../shared/types.ts'
import { Books, UserError } from './books.ts'
import { loginStatus, logOut } from './claude.ts'
import { isPdf, MAX_PDF_BYTES, MAX_PDFS, type Pdf } from './documents.ts'
import { exportCsv, exportXlsx, importCsv, importXlsx } from './files.ts'
import { SignIn } from './login.ts'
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

/** `allowed` are the other names or addresses this server may be reached by, without the port. */
export async function buildApp(dataDir: string, allowed: string[] = []): Promise<{ app: FastifyInstance; books: Books }> {
  const cwd = join(resolve(dataDir), 'claude')
  mkdirSync(cwd, { recursive: true })
  const store = new Store(join(resolve(dataDir), 'inkcell.db'))
  const app = Fastify({ bodyLimit: 20 * 1024 * 1024, forceCloseConnections: true })
  const books = new Books(store, cwd)
  const signIn = new SignIn(cwd)
  app.addHook('preClose', async () => { await Promise.all([books.shutdown(), signIn.cancel()]) })
  app.addHook('onClose', async () => { store.close() })

  // Only the expected addresses, and only this app's own page: blocks other websites from reaching it.
  // A firewall does not replace this, because those requests come from the person's own browser.
  app.addHook('onRequest', async (req, reply) => {
    const { origin, host = '' } = req.headers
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
    const local = isHere(req)
    const now = local ? signIn.state() : { signIn: 'none' }
    const { status, account } = now.signIn === 'waiting' ? { status: 'signed-out' } as const : await loginStatus()
    // Others on the network do not get to know whose account it is.
    return { status, local, ...now, ...(local && account && { account }) }
  })
  // There is no sign-in to the app itself, so someone on the network could change whose Claude account it uses.
  const here = async (req: FastifyRequest) => { if (!isHere(req)) throw new UserError('Signing in only works on the computer that runs InkCell.', 403) }
  app.post('/api/login', { onRequest: here }, async () => ({ url: await signIn.start() }))
  app.post('/api/login/code', { onRequest: here }, async (req, reply) => { await signIn.code(readCode(req.body)); return reply.code(204).send() })
  app.delete('/api/login', { onRequest: here }, async (_req, reply) => { await signIn.cancel(); return reply.code(204).send() })
  app.post('/api/login/out', { onRequest: here }, async (_req, reply) => {
    await signIn.cancel()
    if (!await logOut()) throw new UserError('Could not sign out. Run `claude auth logout` in a terminal.', 502)
    return reply.code(204).send()
  })
  app.get('/api/books', async () => store.books())
  app.post('/api/books', async req => ({ id: books.create(Name.parse(req.body).name, Workbook.empty(), 'Created') }))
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
    return { id: books.create(name.slice(0, 120) || 'Imported', made.snapshot, `Opened ${file.filename}`, made.warnings) }
  })

  app.post('/api/pdfs', async req => {
    const { pdfs, fields } = await readForm(req)
    const { name, ...ask } = PdfBody.parse(fields)
    return { id: books.fromPdfs(name, pdfs, { ...ask, web: false }) }
  })
  app.post('/api/books/:id/pdfs', async (req, reply) => {
    const { id } = Id.parse(req.params)
    books.assertIdle(id)
    const { pdfs, fields } = await readForm(req)
    const ask = AskBody.omit({ web: true }).parse({ ...fields, ...(typeof fields.selection === 'string' && { selection: json(fields.selection) }) })
    books.askPdfs(id, pdfs, { ...ask, web: false })
    return reply.code(202).send()
  })
  app.post('/api/books/:id/continue', async (req, reply) => { books.goOn(Id.parse(req.params).id); return reply.code(202).send() })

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
    try { books.setCell(id, b.tab, b.r, b.c, b.text) } catch (e) { throw e instanceof UserError ? e : new UserError((e as Error).message) }
    return reply.code(204).send()
  })
  app.post('/api/books/:id/paste', async (req, reply) => {
    const b = z.object({ tab: z.string(), r: n, c: n, rows: z.array(z.array(z.string().max(32_767)).min(1)).min(1) }).parse(req.body)
    const { id } = Id.parse(req.params)
    try { books.paste(id, b.tab, b.r, b.c, b.rows) } catch (e) { throw e instanceof UserError ? e : new UserError((e as Error).message) }
    return reply.code(204).send()
  })
  app.post('/api/books/:id/clear', async (req, reply) => {
    const b = z.object({ tab: z.string(), range: RectShape }).parse(req.body)
    const { id } = Id.parse(req.params)
    try { books.clear(id, b.tab, b.range) } catch (e) { throw e instanceof UserError ? e : new UserError((e as Error).message) }
    return reply.code(204).send()
  })
  /** What the person does to a table. The model explains what is wrong with a request, such as a column outside it. */
  const change = (path: string, run: (id: number, body: unknown) => void) => app.post(`/api/books/:id/${path}`, async (req, reply) => {
    const { id } = Id.parse(req.params)
    try { run(id, req.body) } catch (e) { throw e instanceof UserError || e instanceof z.ZodError ? e : new UserError((e as Error).message) }
    return reply.code(204).send()
  })
  /** Any row of the table tells it from others in the tab. */
  const Column = z.object({ tab: z.string(), r: n, c: n.max(MAX_COLS - 1) })
  change('table', (id, body) => { const b = z.object({ tab: z.string(), range: RectShape }).parse(body); books.table(id, b.tab, b.range) })
  change('untable', (id, body) => { const b = z.object({ tab: z.string(), range: RectShape }).parse(body); books.untable(id, b.tab, b.range) })
  change('sort', (id, body) => { const b = Column.extend({ descending: z.boolean() }).parse(body); books.sort(id, b.tab, b.r, b.c, b.descending) })
  change('filter', (id, body) => {
    const b = Column.extend({ filter: z.object({ keep: z.boolean(), values: z.array(z.string().max(32_767)).max(MAX_ROWS) }).nullable() }).parse(body)
    books.filter(id, b.tab, b.r, b.c, b.filter)
  })
  change('resize', (id, body) => {
    const b = z.object({ tab: z.string(), axis: z.enum(['rows', 'columns']), from: n, to: n, px: z.number().positive() }).refine(x => x.to >= x.from).parse(body)
    books.resize(id, b.tab, b.axis, b.from, b.to, b.px)
  })
  const ChartId = z.object({ tab: z.string(), chart: z.number().int() })
  change('chart', (id, body) => {
    const px = z.number().min(0).max(4000)
    const b = ChartId.extend({ at: z.object({ r: n, c: n, dx: px, dy: px, w: px, h: px }) }).parse(body)
    books.placeChart(id, b.tab, b.chart, b.at)
  })
  change('chart/delete', (id, body) => { const b = ChartId.parse(body); books.removeChart(id, b.tab, b.chart) })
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
  app.post('/api/books/:id/messages', async (req, reply) => { books.ask(Id.parse(req.params).id, AskBody.parse(req.body)); return reply.code(202).send() })
  app.post('/api/books/:id/cancel', async (req, reply) => { books.cancel(Id.parse(req.params).id); return reply.code(202).send() })
  app.post('/api/books/:id/revert', async (req, reply) => {
    books.revert(Id.parse(req.params).id, z.object({ revision: z.number().int() }).parse(req.body).revision)
    return reply.code(204).send()
  })

  app.get('/api/books/:id/events', (req, reply) => {
    const { id } = Id.parse(req.params)
    books.state(id)
    reply.hijack()
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
    const stop = books.watch(id, e => reply.raw.write(`data: ${JSON.stringify(e)}\n\n`))
    const beat = setInterval(() => reply.raw.write(': ping\n\n'), 25_000)
    reply.raw.on('close', () => { clearInterval(beat); stop() })
  })

  const dist = resolve(import.meta.dirname, '../dist')
  if (existsSync(dist)) await app.register(fastifyStatic, { root: dist })
  return { app, books }
}
