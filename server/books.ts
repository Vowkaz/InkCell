import { randomUUID } from 'node:crypto'
import { cellName, rectName } from '../shared/a1.ts'
import type { BookState, Raw, Rect, ServerEvent, Snapshot, TurnState } from '../shared/types.ts'
import { runClaude } from './claude.ts'
import type { Store } from './store.ts'
import { buildTools, SYSTEM } from './tools.ts'
import { Workbook } from './workbook.ts'

export class UserError extends Error { constructor(message: string, readonly status = 400) { super(message) } }

interface Turn extends TurnState { token: string; abort: AbortController; edits: number; done: Promise<void> }
interface Open { wb: Workbook; version: number; turn: Turn | null; listeners: Set<(e: ServerEvent) => void> }

export interface Ask { text: string; model: string; selection?: { tab: string; range: Rect } }

/** Open workbooks, the request running on each, and who is watching. */
export class Books {
  private open = new Map<number, Open>()
  private version = Date.now()

  constructor(readonly store: Store, private cwd: string, private mcpUrl: (token: string) => string) {}

  private get(id: number): Open {
    let o = this.open.get(id)
    if (!o) {
      const snap = this.store.snapshot(id)
      if (!snap) throw new UserError('This workbook does not exist.', 404)
      o = { wb: new Workbook(snap), version: ++this.version, turn: null, listeners: new Set() }
      this.open.set(id, o)
    }
    return o
  }

  private idle(id: number): Open {
    const o = this.get(id)
    if (o.turn) throw new UserError('Claude is still working on this workbook. Wait for it to finish, or stop it.', 409)
    return o
  }

  state(id: number): BookState {
    const o = this.get(id)
    const { name, updatedAt } = this.store.book(id)!
    return { id, name, updatedAt, version: o.version, tabs: o.wb.tabInfo(), messages: this.store.messages(id), revisions: this.store.revisions(id),
      turn: o.turn && { text: o.turn.text, steps: o.turn.steps } }
  }

  watch(id: number, fn: (e: ServerEvent) => void): () => void {
    const o = this.get(id)
    o.listeners.add(fn)
    fn({ type: 'state', state: this.state(id) })
    return () => { o.listeners.delete(fn) }
  }

  cells(id: number, tab: string, x: Rect) { const o = this.get(id); return { version: o.version, cells: o.wb.view(tab, x) } }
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
    const o = this.idle(id)
    const at = cellName(r, c)
    let value: Raw = text
    if (text === '') value = null
    else if (/^(true|false)$/i.test(text)) value = text.toLowerCase() === 'true'
    o.wb.setCells(tab, at, [[value]])
    this.store.addRevision(id, 'manual', `Edited ${at} in ${tab}`, o.wb.takeChanges(), o.wb.snapshot())
    this.store.addNote(id, `The user edited ${tab}!${at} by hand.`)
    this.publish(id)
  }

  /** Puts the workbook back to how it was just before a revision. This is a revision too, so it can be undone. */
  revert(id: number, revision: number) {
    this.idle(id)
    const target = this.store.revisions(id).find(r => r.id === revision)
    const snap = target && this.store.snapshot(id, revision)
    if (!snap) throw new UserError('That version is no longer available.', 404)
    this.store.addRevision(id, 'undo', `Undid: ${target.label}`, [], snap)
    this.store.addNote(id, `The user undid this change, and everything after it: "${target.label}".`)
    this.reload(id)
    this.publish(id)
  }

  ask(id: number, ask: Ask) {
    const o = this.idle(id)
    this.store.addMessage(id, { role: 'user', text: ask.text, status: 'ok', revisionId: null })
    const turn: Turn = { token: randomUUID(), abort: new AbortController(), text: '', steps: [], edits: 0, done: Promise.resolve() }
    o.turn = turn
    turn.done = this.run(id, o, turn, ask).catch(e => {
      console.error(e)
      this.fail(id, o, 'error', 'Something went wrong in the app. No changes were kept.')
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

  /** The tools for a running request, found by its one-time token. */
  tools(token: string) {
    for (const o of this.open.values()) {
      const turn = o.turn
      if (turn?.token !== token || turn.abort.signal.aborted) continue
      return buildTools(() => {
        if (o.turn !== turn || turn.abort.signal.aborted) throw new Error('This request was stopped.')
        return o.wb
      }, label => {
        turn.edits++
        turn.steps.push(label)
        o.version = ++this.version
        this.send(o, { type: 'step', label, version: o.version, tabs: o.wb.tabInfo() })
      })
    }
    return null
  }

  private async run(id: number, o: Open, turn: Turn, ask: Ask) {
    const book = this.store.book(id)!
    const run = (session: string | null) => runClaude({
      prompt: this.prompt(o.wb, ask, book.note), system: SYSTEM, model: ask.model, session, cwd: this.cwd,
      mcpUrl: this.mcpUrl(turn.token), signal: turn.abort.signal,
      onText: text => { turn.text += text; this.send(o, { type: 'text', text }) },
    })
    let res = await run(book.session)
    if (res.sessionLost && !turn.abort.signal.aborted && !turn.edits) res = await run(null)

    if (turn.abort.signal.aborted) {
      if (res.session) this.store.setSession(id, res.session)
      this.store.addNote(id, 'The user stopped your previous request. All of its changes were rolled back.')
      return this.fail(id, o, 'cancelled', 'Stopped. No changes were kept.')
    }
    if (res.error) {
      if (turn.edits) this.store.addNote(id, 'Your previous request failed. All of its changes were rolled back.')
      return this.fail(id, o, 'error', turn.edits ? `${res.error}\n\nNo changes were kept.` : res.error)
    }
    this.store.setSession(id, res.session)
    this.store.setNote(id, '')
    const changes = o.wb.takeChanges()
    const revisionId = turn.edits ? this.store.addRevision(id, 'claude', ask.text, changes, o.wb.snapshot()) : null
    this.store.addMessage(id, { role: 'claude', text: turn.text.trim() || 'Done.', status: 'ok', revisionId, steps: turn.steps })
    o.turn = null
    this.publish(id)
  }

  private fail(id: number, o: Open, status: 'cancelled' | 'error', text: string) {
    const edited = !!o.turn?.edits
    o.turn = null
    if (edited) this.reload(id)
    this.store.addMessage(id, { role: 'claude', text, status, revisionId: null })
    this.publish(id)
  }

  private prompt(wb: Workbook, ask: Ask, note: string): string {
    const lines = ['<workbook>', ...wb.tabInfo().map(t => `${t.name}: ${t.rows} rows, ${t.cols} columns`), '</workbook>']
    if (ask.selection) lines.push(`<selection>${ask.selection.tab}!${rectName(ask.selection.range)}</selection>`)
    if (note.trim()) lines.push('<since_last_request>', note.trim(), '</since_last_request>')
    return [...lines, '', ask.text].join('\n')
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
