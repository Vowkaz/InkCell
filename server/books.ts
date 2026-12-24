import { cellName, colName, rectName } from '../shared/a1.ts'
import type { BookState, ChartAt, Doc, Filter, Finding, Message, Raw, Rect, ServerEvent, Snapshot, TurnState } from '../shared/types.ts'
import { perform } from './agent.ts'
import { chartName } from './chart-xml.ts'
import { type Pdf, readPdfs } from './documents.ts'
import type { Store } from './store.ts'
import { Workbook } from './workbook.ts'

export class UserError extends Error { constructor(message: string, readonly status = 400) { super(message) } }

interface Turn extends TurnState { abort: AbortController; done: Promise<void> }
interface Open { wb: Workbook; version: number; turn: Turn | null; listeners: Set<(e: ServerEvent) => void>; waiting: Waiting | null }
/** What was read from PDFs, kept in memory until it is in the workbook. The PDFs themselves are not kept. */
interface Waiting { docs: Doc[]; failed: number; ask: Ask }

export interface Ask { text: string; model: string; web: boolean; selection?: { tab: string; range: Rect } }

const typed = (text: string): Raw => (text === '' ? null : /^(true|false)$/i.test(text) ? text.toLowerCase() === 'true' : text)

/** Consecutive rows of a list, as the index of the first and how many. */
function runs(rows: number[]): [number, number][] {
  const out: [number, number][] = []
  rows.forEach((r, i) => { if (i && rows[i - 1] === r - 1) out.at(-1)![1]++; else out.push([i, 1]) })
  return out
}

/** Open workbooks, the request running on each, and who is watching. */
export class Books {
  private open = new Map<number, Open>()
  private version = Date.now()

  constructor(readonly store: Store, private cwd: string) {}

  private get(id: number): Open {
    let o = this.open.get(id)
    if (!o) {
      const snap = this.store.snapshot(id)
      if (!snap) throw new UserError('This workbook does not exist.', 404)
      o = { wb: new Workbook(snap), version: ++this.version, turn: null, listeners: new Set(), waiting: null }
      this.open.set(id, o)
    }
    return o
  }

  /** Refuses early, before a large upload is taken in. */
  assertIdle(id: number) { this.idle(id) }

  private idle(id: number): Open {
    const o = this.get(id)
    if (o.turn) throw new UserError('Claude is still working on this workbook. Wait for it to finish, or stop it.', 409)
    return o
  }

  state(id: number): BookState {
    const o = this.get(id)
    const { name, updatedAt } = this.store.book(id)!
    return { id, name, updatedAt, version: o.version, tabs: o.wb.tabInfo().map(t => (t.tables ? { ...t, hidden: o.wb.hiddenRows(t.name) } : t)), messages: this.store.messages(id), revisions: this.store.revisions(id),
      turn: o.turn && { phase: o.turn.phase },
      waiting: o.waiting && { read: o.waiting.docs.length, failed: o.waiting.failed } }
  }

  watch(id: number, fn: (e: ServerEvent) => void): () => void {
    const o = this.get(id)
    o.listeners.add(fn)
    fn({ type: 'state', state: this.state(id) })
    return () => { o.listeners.delete(fn) }
  }

  cells(id: number, tab: string, x: Rect) { const o = this.get(id); return { version: o.version, cells: o.wb.view(tab, x) } }
  values(id: number, tab: string, r: number, c: number, query: string) { return this.get(id).wb.columnValues(tab, c, query, 500, r) }
  stats(id: number, tab: string, x: Rect) { return this.get(id).wb.stats(tab, x) }
  snapshot(id: number): Snapshot { return this.get(id).wb.snapshot() }

  create(name: string, snap: Snapshot, label: string, warnings: string[] = []) {
    const id = this.store.createBook(name, snap, label)
    if (warnings.length) this.store.addMessage(id, { role: 'claude', text: warnings.join('\n'), status: 'ok', revisionId: null })
    return id
  }

  rename(id: number, name: string) { this.get(id); this.store.renameBook(id, name); this.publish(id) }

  delete(id: number) {
    const o = this.idle(id)
    o.wb.destroy()
    this.open.delete(id)
    this.store.deleteBook(id)
  }

  /** A quick fix typed by the user. */
  setCell(id: number, tab: string, r: number, c: number, text: string) {
    this.manual(id, `Edited ${cellName(r, c)} in ${tab}`, wb => {
      wb.setCells(tab, cellName(r, c), [[typed(text)]])
      if (text) wb.growTable(tab, { r1: r, c1: c, r2: r, c2: c })
    })
  }

  /** A block pasted by the user, as one revision. Rows that a filter hides are skipped, not overwritten. */
  paste(id: number, tab: string, r: number, c: number, rows: string[][]) {
    const { wb } = this.get(id)
    // Every hidden row pushes the end one row further.
    const hidden = wb.hiddenRows(tab).reduce((n, [a, b]) => n + (b >= r ? b - Math.max(a, r) + 1 : 0), 0)
    const target = wb.visibleRows(tab, r, r + rows.length - 1 + hidden).slice(0, rows.length)
    const x = { r1: r, c1: c, r2: target.at(-1)!, c2: c + Math.max(...rows.map(x => x.length)) - 1 }
    this.manual(id, `Pasted ${rectName(x)} in ${tab}`, wb => {
      for (const [i, n] of runs(target)) wb.setCells(tab, cellName(target[i], c), rows.slice(i, i + n).map(x => x.map(typed)))
      wb.growTable(tab, x)
    })
  }

  /** Empties the cells that show and keeps their formatting. */
  clear(id: number, tab: string, x: Rect) {
    this.manual(id, `Cleared ${rectName(x)} in ${tab}`, wb => {
      const rows = wb.visibleRows(tab, x.r1, x.r2)
      for (const [i, n] of runs(rows)) wb.clear(tab, rectName({ ...x, r1: rows[i], r2: rows[i] + n - 1 }), false)
    })
  }

  /** Turns the selection, or the list around it, into a table. */
  table(id: number, tab: string, at: Rect) {
    const x = this.get(id).wb.detectTable(tab, at)
    this.manual(id, `Made ${rectName(x)} a table in ${tab}`, wb => { wb.setTable(tab, x) }, true)
  }

  /** The table under the selection goes back to plain cells. */
  untable(id: number, tab: string, at: Rect) {
    this.manual(id, `Turned the table back into plain cells in ${tab}`, wb => wb.removeTable(tab, at), true)
  }

  sort(id: number, tab: string, r: number, c: number, descending: boolean) {
    this.manual(id, `Sorted by column ${colName(c)} in ${tab}`, wb => { wb.sortTable(tab, c, descending, r) })
  }

  filter(id: number, tab: string, r: number, c: number, filter: Filter | null) {
    this.manual(id, `${filter ? 'Filtered' : 'Removed the filter from'} column ${colName(c)} in ${tab}`, wb => wb.setFilter(tab, c, filter, r), true)
  }

  charts(id: number, tab: string) { const o = this.get(id); return { version: o.version, charts: o.wb.chartViews(tab) } }

  placeChart(id: number, tab: string, chart: number, at: ChartAt) {
    const c = this.get(id).wb.chart(tab, chart)
    this.manual(id, `${at.w === c.at.w && at.h === c.at.h ? 'Moved' : 'Resized'} the chart "${chartName(c)}" in ${tab}`, wb => wb.placeChart(tab, chart, at), true)
  }

  removeChart(id: number, tab: string, chart: number) {
    const name = chartName(this.get(id).wb.chart(tab, chart))
    this.manual(id, `Deleted the chart "${name}" from ${tab}`, wb => wb.removeChart(tab, chart), true)
  }

  /** Columns or rows dragged by their border, first and last included. */
  resize(id: number, tab: string, axis: 'rows' | 'columns', from: number, to: number, px: number) {
    this.manual(id, `Resized ${axis} in ${tab}`, wb => {
      if (axis === 'rows') wb.setHeight(tab, `${from + 1}:${to + 1}`, px)
      else wb.setWidth(tab, `${colName(from)}:${colName(to)}`, px)
    }, true)
  }

  private manual(id: number, label: string, edit: (wb: Workbook) => void, always = false) {
    const o = this.idle(id)
    edit(o.wb)
    const changes = o.wb.takeChanges()
    if (!changes.length && !always) return
    this.store.addRevision(id, 'manual', label, changes, o.wb.snapshot())
    this.publish(id)
  }

  /** Puts the workbook back to how it was just before a revision. This is a revision too, so it can be undone. */
  revert(id: number, revision: number) {
    this.idle(id)
    const target = this.store.revisions(id).find(r => r.id === revision)
    const snap = target && this.store.snapshot(id, revision)
    if (!snap) throw new UserError('That version is no longer available.', 404)
    this.store.addRevision(id, 'undo', `Undid: ${target.label}`, [], snap)
    this.reload(id)
    this.publish(id)
  }

  ask(id: number, ask: Ask) {
    const o = this.idle(id)
    this.store.addMessage(id, { role: 'user', text: ask.text, status: 'ok', revisionId: null })
    this.start(id, o, 'writing', turn => this.run(id, o, turn, ask))
  }

  /** Makes a workbook out of PDFs. */
  fromPdfs(name: string, pdfs: Pdf[], ask: Ask): number {
    const id = this.store.createBook(name, Workbook.empty(), 'Created')
    this.askPdfs(id, pdfs, ask)
    return id
  }

  /** Puts what is in PDFs into a workbook. If one cannot be read, it waits for the person to go on without it. */
  askPdfs(id: number, pdfs: Pdf[], ask: Ask) {
    const o = this.idle(id)
    o.waiting = null
    this.store.addMessage(id, { role: 'user', text: `${ask.text}\n\n${pdfs.map(p => p.file).join('\n')}`, status: 'ok', revisionId: null })
    this.start(id, o, 'reading', async turn => {
      const { docs, failed } = await readPdfs(pdfs, { wish: ask.text, model: ask.model, cwd: this.cwd, signal: turn.abort.signal })
      if (turn.abort.signal.aborted) return this.answer(id, o, { text: 'Stopped. No changes were kept.', status: 'cancelled' })
      if (docs.length) o.waiting = { docs, failed: failed.length, ask }
      if (!failed.length) return this.run(id, o, turn, ask)
      const why = failed.map(f => `Could not read ${f.file}: ${f.why.replaceAll('\n', ' ')}`)
      this.answer(id, o, { text: [...why, '', docs.length ? 'The other PDFs were read. Go on without these, or open all of them again.' : 'No PDF could be read, so there is nothing to build.'].join('\n'), status: 'error' })
    })
  }

  /** Builds from the PDFs that were read, after some could not be or after a request that failed. */
  goOn(id: number) {
    const o = this.idle(id)
    if (!o.waiting) throw new UserError('What was read from the PDFs is no longer here. Open them again.', 404)
    this.ask(id, o.waiting.ask)
  }

  private start(id: number, o: Open, phase: Turn['phase'], work: (turn: Turn) => Promise<void>) {
    const turn: Turn = { abort: new AbortController(), phase, done: Promise.resolve() }
    o.turn = turn
    turn.done = work(turn).catch(e => {
      console.error(e)
      this.answer(id, o, { text: 'Something went wrong in the app. No changes were kept.', status: 'error' })
    })
    this.publish(id)
  }

  cancel(id: number) { this.get(id).turn?.abort.abort() }
  settled(id: number) { return this.get(id).turn?.done ?? Promise.resolve() }

  async shutdown() {
    const turns = [...this.open.values()].flatMap(o => o.turn ?? [])
    turns.forEach(t => t.abort.abort())
    await Promise.all(turns.map(t => t.done))
  }

  /** Works on a copy. The open workbook only changes once the result has been checked. */
  private async run(id: number, o: Open, turn: Turn, ask: Ask) {
    const res = await perform({
      ...ask, snapshot: o.wb.snapshot(), history: this.store.revisions(id).slice(-6).map(r => r.label), cwd: this.cwd, signal: turn.abort.signal,
      documents: o.waiting?.docs,
      onPhase: phase => { turn.phase = phase; this.send(o, { type: 'phase', phase }) },
    })
    const { web } = res
    if (turn.abort.signal.aborted) return this.answer(id, o, { text: 'Stopped. No changes were kept.', status: 'cancelled', web })
    if ('error' in res) return this.answer(id, o, { text: res.error, status: 'error', script: res.script, web })
    if (!res.snapshot) return this.answer(id, o, { text: res.reply, status: 'ok', script: res.script, web })
    o.waiting = null
    const revisionId = this.store.addRevision(id, 'claude', ask.text, res.changes, res.snapshot)
    this.reload(id)
    this.answer(id, o, { text: 'Done.', status: 'ok', revisionId, steps: res.summary, script: res.script, web })
  }

  private answer(id: number, o: Open, m: { text: string; status: Message['status']; revisionId?: number; steps?: string[]; script?: string; web?: Finding[] }) {
    o.turn = null
    this.store.addMessage(id, { role: 'claude', revisionId: null, ...m })
    this.publish(id)
  }

  private reload(id: number) {
    const o = this.get(id)
    o.wb.destroy()
    o.wb = new Workbook(this.store.snapshot(id)!)
  }

  private publish(id: number) {
    const o = this.get(id)
    o.version = ++this.version
    this.send(o, { type: 'state', state: this.state(id) })
  }

  private send(o: Open, e: ServerEvent) { for (const fn of o.listeners) fn(e) }
}
