import { createHash } from 'node:crypto'
import { cellName, colName, rectName } from '../shared/a1.ts'
import type { Author, BookState, ChartAt, Doc, Filter, Finding, Message, Person, Raw, Rect, ServerEvent, Snapshot, TurnState } from '../shared/types.ts'
import { Abouts } from './about.ts'
import { perform } from './agent.ts'
import { chartName } from './chart-xml.ts'
import { type Pdf, readPdfs } from './documents.ts'
import { UserError } from './errors.ts'
import type { OwnClaude } from './own-claude.ts'
import type { Store } from './store.ts'
import { Workbook } from './workbook.ts'

export { UserError }

interface Turn { phase: TurnState['phase']; chat: string | null; by?: string; abort: AbortController; done: Promise<void> }
interface Open { wb: Workbook; version: number; turn: Turn | null; listeners: Map<(e: ServerEvent) => void, Viewer>; waiting: Map<string | null, Waiting>; people: Map<string, Person>; leaving: Map<string, NodeJS.Timeout> }
/** How long an agent stays among the people after a change. It has no connection that says when it left. */
const AGENT_STAYS = 60_000
/** What a tab says of itself. `tab` and `key` are secrets: others only see what `Person` has. */
export interface Visitor { tab: string; key: string; name: string
  /** The account, in team mode. It counts instead of the name and the key. */
  account?: Author }
/** What was read from PDFs, kept in memory until it is in the workbook. The PDFs themselves are not kept. */
interface Waiting { docs: Doc[]; failed: number; ask: Ask }

export interface Ask { text: string; model: string; web: boolean; selection?: { tab: string; range: Rect }; by?: Author
  /** The account that the request uses, if it is not the one of this computer, and whose conversation it stays in. */
  own?: OwnClaude }
/** Which conversation someone sees: null for the owner's. With `old`, also what was asked before team mode. */
export interface Viewer { chat: string | null; old?: boolean }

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
  /** Who is behind each tab, also while its connection is down for a moment. */
  private authors = new Map<string, Author>()

  readonly abouts: Abouts

  constructor(readonly store: Store, private cwd: string) { this.abouts = new Abouts(store, cwd) }

  private get(id: number): Open {
    let o = this.open.get(id)
    if (!o) {
      const snap = this.store.snapshot(id)
      if (!snap) throw new UserError('This workbook does not exist.', 404)
      o = { wb: new Workbook(snap), version: ++this.version, turn: null, listeners: new Map(), waiting: new Map(), people: new Map(), leaving: new Map() }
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

  state(id: number, chat: string | null = null, old = false): BookState {
    const o = this.get(id), waiting = o.waiting.get(chat)
    const { name, updatedAt } = this.store.book(id)!
    return { id, name, updatedAt, version: o.version, tabs: o.wb.tabInfo().map(t => (t.tables ? { ...t, hidden: o.wb.hiddenRows(t.name) } : t)), messages: this.store.messages(id, chat, old), revisions: this.store.revisions(id),
      turn: o.turn && { phase: o.turn.phase, ...(o.turn.chat !== chat && { other: true }) },
      waiting: waiting ? { read: waiting.docs.length, failed: waiting.failed } : null }
  }

  /** A program can watch without saying who it is, and then nobody sees it. */
  watch(id: number, fn: (e: ServerEvent) => void, who?: Visitor, viewer: Viewer = { chat: null }): () => void {
    const o = this.get(id)
    let me: Person | undefined
    if (who) {
      // The same tab, back before the old connection was given up.
      const n = this.number(o, who.tab)
      me = who.account ? { n, ...who.account } : { n, id: createHash('sha256').update(who.key).digest('hex').slice(0, 12), name: who.name || `Guest ${n}` }
      o.people.set(who.tab, me)
      if (!who.account) this.remember(who.tab, me)
    }
    o.listeners.set(fn, viewer)
    fn({ type: 'state', state: this.state(id, viewer.chat, viewer.old) })
    if (me) { fn({ type: 'you', n: me.n, id: me.id }); this.meet(o) } else fn({ type: 'people', people: [...o.people.values()] })
    return () => {
      o.listeners.delete(fn)
      if (who && o.people.get(who.tab) === me) { o.people.delete(who.tab); this.meet(o) }
    }
  }

  /** The number of someone who is here, or the lowest one free. */
  private number(o: Open, key: string): number {
    const old = o.people.get(key)?.n
    if (old) return old
    const taken = new Set([...o.people.values()].map(p => p.n))
    let n = 1
    while (taken.has(n)) n++
    return n
  }

  /** The same name is always the same agent, also after the app restarts. */
  agent(name: string): Author { return { id: createHash('sha256').update(`agent\n${name}`).digest('hex').slice(0, 12), name, agent: true } }

  /** Shows an agent where it just made a change, for a while. */
  private visit(o: Open, by: Author | undefined, at?: Person['at']) {
    if (!by?.agent) return
    // No secret of a tab has a colon.
    const key = `agent:${by.id}`
    o.people.set(key, { n: this.number(o, key), ...by, at: at ?? o.people.get(key)?.at })
    clearTimeout(o.leaving.get(key))
    o.leaving.set(key, setTimeout(() => { o.people.delete(key); o.leaving.delete(key); this.meet(o) }, AGENT_STAYS).unref())
    this.meet(o)
  }

  /** Where someone is, and their name now. */
  presence(id: number, tab: string, name: string, at: Person['at'], account?: Author) {
    const o = this.get(id), p = o.people.get(tab)
    if (!p || (account && p.id !== account.id)) return
    const said = account?.name ?? (name || `Guest ${p.n}`)
    if (p.name === said && JSON.stringify(p.at) === JSON.stringify(at)) return
    p.name = said
    p.at = at
    if (!account) this.remember(tab, p)
    this.meet(o)
  }

  author(tab: unknown): Author | undefined { return typeof tab === 'string' ? this.authors.get(tab) : undefined }

  private remember(tab: string, { id, name }: Author) {
    this.authors.delete(tab)
    this.authors.set(tab, { id, name })
    if (this.authors.size > 1000) this.authors.delete(this.authors.keys().next().value!)
  }

  private meet(o: Open) { this.send(o, { type: 'people', people: [...o.people.values()].sort((a, b) => a.n - b.n) }) }

  cells(id: number, tab: string, x: Rect) { const o = this.get(id); return { version: o.version, cells: o.wb.view(tab, x) } }
  values(id: number, tab: string, r: number, c: number, query: string) { return this.get(id).wb.columnValues(tab, c, query, 500, r) }
  stats(id: number, tab: string, x: Rect) { return this.get(id).wb.stats(tab, x) }
  snapshot(id: number): Snapshot { return this.get(id).wb.snapshot() }

  create(name: string, snap: Snapshot, label: string, warnings: string[] = [], by?: Author, chat?: string) {
    const id = this.store.createBook(name, snap, label, by)
    if (warnings.length) this.store.addMessage(id, { role: 'claude', text: warnings.join('\n'), status: 'ok', revisionId: null, chat })
    return id
  }

  rename(id: number, name: string) { this.get(id); this.store.renameBook(id, name); this.publish(id) }

  delete(id: number) {
    const o = this.idle(id)
    // Its number may be used again.
    void this.abouts.stop(c => c.id === id)
    o.wb.destroy()
    this.open.delete(id)
    this.store.deleteBook(id)
    this.send(o, { type: 'gone' })
  }

  /** A quick fix typed by the user. */
  setCell(id: number, tab: string, r: number, c: number, text: string, by?: Author) {
    this.manual(id, by, `Edited ${cellName(r, c)} in ${tab}`, wb => {
      wb.setCells(tab, cellName(r, c), [[typed(text)]])
      if (text) wb.growTable(tab, { r1: r, c1: c, r2: r, c2: c })
    })
  }

  /** A block pasted by the user, as one revision. Rows that a filter hides are skipped, not overwritten. */
  paste(id: number, tab: string, r: number, c: number, rows: string[][], by?: Author) {
    const { wb } = this.get(id)
    // Every hidden row pushes the end one row further.
    const hidden = wb.hiddenRows(tab).reduce((n, [a, b]) => n + (b >= r ? b - Math.max(a, r) + 1 : 0), 0)
    const target = wb.visibleRows(tab, r, r + rows.length - 1 + hidden).slice(0, rows.length)
    const x = { r1: r, c1: c, r2: target.at(-1)!, c2: c + Math.max(...rows.map(x => x.length)) - 1 }
    this.manual(id, by, `Pasted ${rectName(x)} in ${tab}`, wb => {
      for (const [i, n] of runs(target)) wb.setCells(tab, cellName(target[i], c), rows.slice(i, i + n).map(x => x.map(typed)))
      wb.growTable(tab, x)
    })
  }

  /** Empties the cells that show and keeps their formatting. */
  clear(id: number, tab: string, x: Rect, by?: Author) {
    this.manual(id, by, `Cleared ${rectName(x)} in ${tab}`, wb => {
      const rows = wb.visibleRows(tab, x.r1, x.r2)
      for (const [i, n] of runs(rows)) wb.clear(tab, rectName({ ...x, r1: rows[i], r2: rows[i] + n - 1 }), false)
    })
  }

  /** Turns the selection, or the list around it, into a table. */
  table(id: number, tab: string, at: Rect, by?: Author) {
    const x = this.get(id).wb.detectTable(tab, at)
    this.manual(id, by, `Made ${rectName(x)} a table in ${tab}`, wb => { wb.setTable(tab, x) }, true)
  }

  /** The table under the selection goes back to plain cells. */
  untable(id: number, tab: string, at: Rect, by?: Author) {
    this.manual(id, by, `Turned the table back into plain cells in ${tab}`, wb => wb.removeTable(tab, at), true)
  }

  sort(id: number, tab: string, r: number, c: number, descending: boolean, by?: Author) {
    this.manual(id, by, `Sorted by column ${colName(c)} in ${tab}`, wb => { wb.sortTable(tab, c, descending, r) })
  }

  filter(id: number, tab: string, r: number, c: number, filter: Filter | null, by?: Author) {
    this.manual(id, by, `${filter ? 'Filtered' : 'Removed the filter from'} column ${colName(c)} in ${tab}`, wb => wb.setFilter(tab, c, filter, r), true)
  }

  charts(id: number, tab: string) { const o = this.get(id); return { version: o.version, charts: o.wb.chartViews(tab) } }

  placeChart(id: number, tab: string, chart: number, at: ChartAt, by?: Author) {
    const c = this.get(id).wb.chart(tab, chart)
    this.manual(id, by, `${at.w === c.at.w && at.h === c.at.h ? 'Moved' : 'Resized'} the chart "${chartName(c)}" in ${tab}`, wb => wb.placeChart(tab, chart, at), true)
  }

  removeChart(id: number, tab: string, chart: number, by?: Author) {
    const name = chartName(this.get(id).wb.chart(tab, chart))
    this.manual(id, by, `Deleted the chart "${name}" from ${tab}`, wb => wb.removeChart(tab, chart), true)
  }

  /** Columns or rows dragged by their border, first and last included. */
  resize(id: number, tab: string, axis: 'rows' | 'columns', from: number, to: number, px: number, by?: Author) {
    this.manual(id, by, `Resized ${axis} in ${tab}`, wb => {
      if (axis === 'rows') wb.setHeight(tab, `${from + 1}:${to + 1}`, px)
      else wb.setWidth(tab, `${colName(from)}:${colName(to)}`, px)
    }, true)
  }

  private manual(id: number, by: Author | undefined, label: string, edit: (wb: Workbook) => void, always = false) {
    const o = this.idle(id)
    edit(o.wb)
    const changes = o.wb.takeChanges()
    if (!changes.length && !always) return
    this.store.addRevision(id, 'manual', label, changes, o.wb.snapshot(), by)
    this.publish(id)
    const x = changes[0]
    this.visit(o, by, x && { tab: x.tab, range: { r1: x.r1, c1: x.c1, r2: x.r2, c2: x.c2 } })
  }

  /** Puts the workbook back to how it was just before a revision. This is a revision too, so it can be undone.
   * `seen` is the last revision the person knew of: what others did after it would go away without anyone noticing. */
  revert(id: number, revision: number, seen?: number, by?: Author) {
    this.idle(id)
    const all = this.store.revisions(id)
    if (seen !== undefined && all.at(-1)?.id !== seen) throw new UserError('Someone changed the workbook just now, so nothing was undone. Look at it and try again.', 409)
    const target = all.find(r => r.id === revision)
    const snap = target && this.store.snapshot(id, revision)
    if (!snap) throw new UserError('That version is no longer available.', 404)
    this.store.addRevision(id, 'undo', `Undid: ${target.label}`, [], snap, by)
    this.reload(id)
    this.publish(id)
    this.visit(this.get(id), by)
  }

  ask(id: number, ask: Ask) {
    const o = this.idle(id)
    this.store.addMessage(id, { role: 'user', text: ask.text, status: 'ok', revisionId: null, author: ask.by, chat: ask.own?.id })
    this.start(id, o, 'writing', ask, turn => this.run(id, o, turn, ask))
    this.visit(o, ask.by, ask.selection)
  }

  /** Makes a workbook out of PDFs. */
  fromPdfs(name: string, pdfs: Pdf[], ask: Ask): number {
    const id = this.store.createBook(name, Workbook.empty(), 'Created', ask.by)
    this.askPdfs(id, pdfs, ask)
    return id
  }

  /** Puts what is in PDFs into a workbook. If one cannot be read, it waits for the person to go on without it. */
  askPdfs(id: number, pdfs: Pdf[], ask: Ask) {
    const o = this.idle(id), chat = ask.own?.id ?? null
    o.waiting.delete(chat)
    this.store.addMessage(id, { role: 'user', text: `${ask.text}\n\n${pdfs.map(p => p.file).join('\n')}`, status: 'ok', revisionId: null, author: ask.by, chat })
    this.start(id, o, 'reading', ask, async turn => {
      const { docs, failed } = await readPdfs(pdfs, { wish: ask.text, model: ask.model, cwd: this.cwd, home: ask.own?.home, signal: turn.abort.signal })
      if (turn.abort.signal.aborted) return this.answer(id, o, { text: 'Stopped. No changes were kept.', status: 'cancelled' })
      if (docs.length) o.waiting.set(chat, { docs, failed: failed.length, ask })
      if (!failed.length) return this.run(id, o, turn, ask)
      const why = failed.map(f => `Could not read ${f.file}: ${f.why.replaceAll('\n', ' ')}`)
      this.answer(id, o, { text: [...why, '', docs.length ? 'The other PDFs were read. Go on without these, or open all of them again.' : 'No PDF could be read, so there is nothing to build.'].join('\n'), status: 'error' })
    })
  }

  /** Builds from the PDFs that were read, after some could not be or after a request that failed. */
  goOn(id: number, by?: Author, own?: OwnClaude) {
    const waiting = this.idle(id).waiting.get(own?.id ?? null)
    if (!waiting) throw new UserError('What was read from the PDFs is no longer here. Open them again.', 404)
    this.ask(id, { ...waiting.ask, by, own })
  }

  private start(id: number, o: Open, phase: Turn['phase'], ask: Ask, work: (turn: Turn) => Promise<void>) {
    const turn: Turn = { by: ask.by?.id, chat: ask.own?.id ?? null, abort: new AbortController(), phase, done: Promise.resolve() }
    o.turn = turn
    turn.done = work(turn).catch(e => {
      console.error(e)
      this.answer(id, o, { text: 'Something went wrong in the app. No changes were kept.', status: 'error' })
    })
    this.publish(id)
  }

  /** With `only`, stops the request just if it is from that conversation. */
  cancel(id: number, only?: string) {
    const { turn } = this.get(id)
    if (turn && only !== undefined && turn.chat !== only) throw new UserError('Only the owner of this InkCell can do that.', 403)
    turn?.abort.abort()
  }
  /** Stops what guests asked and lets go of what was read for them, when the sharing ends. */
  async cancelGuests() {
    const turns = [...this.open.values()].flatMap(o => {
      for (const chat of o.waiting.keys()) if (chat !== null) o.waiting.delete(chat)
      return o.turn && o.turn.chat !== null ? [o.turn] : []
    })
    turns.forEach(t => t.abort.abort())
    await Promise.all([...turns.map(t => t.done), this.abouts.stop(c => !!c.own)])
  }
  /** Whose request is running, if any. */
  asking(id: number) { return this.open.get(id)?.turn?.by }
  /** Stops what someone asked, when they lose their access. */
  async cancelBy(author: string) {
    const turns = [...this.open.values()].flatMap(o => (o.turn?.by === author ? [o.turn] : []))
    turns.forEach(t => t.abort.abort())
    await Promise.all([...turns.map(t => t.done), this.abouts.stop(c => c.own?.id === author)])
  }
  settled(id: number) { return this.get(id).turn?.done ?? Promise.resolve() }

  async shutdown() {
    const turns = [...this.open.values()].flatMap(o => o.turn ?? [])
    turns.forEach(t => t.abort.abort())
    await Promise.all([...turns.map(t => t.done), this.abouts.stop(() => true)])
  }

  /** Works on a copy. The open workbook only changes once the result has been checked. */
  private async run(id: number, o: Open, turn: Turn, ask: Ask) {
    const chat = ask.own?.id ?? null
    // The last message is this request itself.
    const said = this.store.messages(id, chat).slice(-7, -1)
    const res = await perform({
      chat: said,
      ...ask, snapshot: o.wb.snapshot(), history: this.store.revisions(id).slice(-6).map(r => r.label), cwd: this.cwd, home: ask.own?.home, signal: turn.abort.signal,
      documents: o.waiting.get(chat)?.docs,
      onPhase: phase => { turn.phase = phase; this.send(o, { type: 'phase', phase }) },
    })
    const { web } = res
    if (turn.abort.signal.aborted) return this.answer(id, o, { text: 'Stopped. No changes were kept.', status: 'cancelled', web })
    if ('error' in res) return this.answer(id, o, { text: res.error, status: 'error', script: res.script, web })
    if (!res.snapshot) return this.answer(id, o, { text: res.reply, status: 'ok', script: res.script, web })
    o.waiting.delete(chat)
    const revisionId = this.store.addRevision(id, 'claude', ask.text, res.changes, res.snapshot, ask.by)
    this.reload(id)
    this.answer(id, o, { text: 'Done.', status: 'ok', revisionId, steps: res.summary, script: res.script, web })
  }

  private answer(id: number, o: Open, m: { text: string; status: Message['status']; revisionId?: number; steps?: string[]; script?: string; web?: Finding[] }) {
    const chat = o.turn?.chat
    o.turn = null
    this.store.addMessage(id, { role: 'claude', revisionId: null, chat, ...m })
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
    const states = new Map<string | null, BookState>()
    for (const [fn, { chat, old }] of o.listeners) {
      if (!states.has(chat)) states.set(chat, this.state(id, chat, old))
      fn({ type: 'state', state: states.get(chat)! })
    }
  }

  private send(o: Open, e: ServerEvent) { for (const fn of o.listeners.keys()) fn(e) }
}
