import { DOMParser, type Document, type Element, XMLSerializer } from '@xmldom/xmldom'
import { colIndex, colName } from '../shared/a1.ts'
import { display } from '../shared/format.ts'
import type { CellView, Chart, ChartRef, Rect } from '../shared/types.ts'

/** The size of a sheet in Excel, which is what a whole column or row reaches. */
export const LAST_ROW = 1_048_575
export const LAST_COL = 16_383
export const MAX_CHARTS = 200
/** Excel takes far fewer. More than this only makes a file slow to read. */
const MAX_AREAS = 1000
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

export function parseXml(xml: string): Document {
  // Nothing in an .xlsx needs a DTD, and one could make a small file grow without end.
  if (/<!DOCTYPE/i.test(xml)) throw new Error('A DTD is not allowed.')
  return new DOMParser({ onError: (level, message) => { if (level !== 'warning') throw new Error(message) } }).parseFromString(xml.replace(/^\uFEFF/, ''), 'text/xml')
}
export const toXml = (node: Document | Element) => new XMLSerializer().serializeToString(node)

export const kids = (e: Element, name?: string): Element[] => Array.from(e.childNodes).filter((n): n is Element => n.nodeType === 1 && (!name || (n as Element).localName === name))
/** The first element down a path of names. */
export const down = (e: Element | undefined, ...path: string[]): Element | undefined => path.reduce<Element | undefined>((x, name) => x && kids(x, name)[0], e)
export const all = (e: Element | Document, ...names: string[]): Element[] => Array.from(e.getElementsByTagNameNS('*', '*')).filter(x => names.includes(x.localName!))
export const cut = (e: Element | undefined) => { e?.parentNode?.removeChild(e) }
export const above = (e: Element, ...names: string[]): Element | undefined => {
  for (let x = e.parentNode as Element | null; x?.nodeType === 1; x = x.parentNode as Element | null) if (names.includes(x.localName!)) return x
}
/** Without the characters that XML cannot hold, which would make a file unreadable. */
export const clean = (text: string) => text.replace(/[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu, '')
/** A new element with the namespace and prefix of another. */
export function make(like: Element, name: string, attributes: Record<string, string | number> = {}, ...children: (Element | string)[]): Element {
  const doc = like.ownerDocument!
  const e = doc.createElementNS(like.namespaceURI, like.prefix ? `${like.prefix}:${name}` : name)
  for (const [k, v] of Object.entries(attributes)) e.setAttribute(k, clean(String(v)))
  for (const x of children) e.appendChild(typeof x === 'string' ? doc.createTextNode(clean(x)) : x)
  return e
}
/** The attributes that name a relationship, such as r:id and r:embed. */
export const relAttributes = (e: Element) => Array.from(e.attributes).filter(a => a.namespaceURI === REL || /\/officeDocument\/relationships$/.test(a.namespaceURI ?? ''))

/** Every place of a chart with a range of cells, including those in extensions. */
export const places = (doc: Document) => all(doc, 'f', 'sqref').filter(e => e.textContent!.trim())

/** Splits at a character that is not inside a quoted tab name. */
function split(text: string, by: string): string[] {
  const out = ['']
  let quoted = false
  for (const ch of text) {
    if (ch === "'") quoted = !quoted
    if (ch === by && !quoted) out.push('')
    else out[out.length - 1] += ch
  }
  return out
}

function readArea(text: string): Rect | null {
  const m = /^\$?([A-Z]{1,3})?\$?(\d+)?(?::\$?([A-Z]{1,3})?\$?(\d+)?)?$/i.exec(text)
  if (!m || (!m[1] && !m[2])) return null
  const [, a, b, c, d] = m
  if (!text.includes(':') ? !a || !b : !!a !== !!c || !!b !== !!d) return null
  const rows = [b ? Number(b) - 1 : 0, d ? Number(d) - 1 : b ? Number(b) - 1 : LAST_ROW]
  const cols = [a ? colIndex(a) : 0, c ? colIndex(c) : a ? colIndex(a) : LAST_COL]
  const x = { r1: Math.min(...rows), c1: Math.min(...cols), r2: Math.max(...rows), c2: Math.max(...cols) }
  return x.r1 < 0 || x.r2 > LAST_ROW || x.c2 > LAST_COL ? null : x
}

/** What a formula of a chart points to, or null when it is not a fixed range of this workbook. */
export function readRef(text: string, tabs: string[], names: (name: string, tab?: string) => string | undefined = () => undefined, depth = 0): ChartRef | null {
  const formula = text.trim().replace(/^=/, '').replace(/^\((.*)\)$/s, '$1')
  let tab: string | undefined
  const areas: Rect[] = []
  for (const piece of split(formula, ',')) {
    if (areas.length > MAX_AREAS) return null
    const parts = split(piece.trim(), '!')
    const cells = parts.pop()!
    const owner = parts.join('!').replace(/^'(.*)'$/s, '$1').replaceAll("''", "'")
    const own = tabs.find(t => t.toLowerCase() === owner.toLowerCase())
    const area = readArea(cells)
    if (!area) {
      // A name can be written after its tab or after the name of the file.
      const means = depth < 5 && !/^\[[1-9]/.test(owner) ? names(cells, own) : undefined
      const ref = means === undefined ? null : readRef(means, tabs, names, depth + 1)
      if (!ref || (tab && ref.tab !== tab)) return null
      tab = ref.tab
      areas.push(...ref.areas)
      continue
    }
    if (!own || (tab && own !== tab)) return null
    tab = own
    areas.push(area)
  }
  return tab === undefined ? null : { tab, areas }
}

export function writeRef({ tab, areas }: ChartRef): string {
  const name = /^[\p{L}_][\p{L}\d_]*$/u.test(tab) && !/^([A-Z]{1,3}\d+|R\d*(C\d*)?|C\d*|TRUE|FALSE)$/i.test(tab) ? tab : `'${tab.replaceAll("'", "''")}'`
  const each = areas.map(x => {
    if (x.r1 === 0 && x.r2 === LAST_ROW) return `${name}!$${colName(x.c1)}:$${colName(x.c2)}`
    if (x.c1 === 0 && x.c2 === LAST_COL) return `${name}!$${x.r1 + 1}:$${x.r2 + 1}`
    const first = `$${colName(x.c1)}$${x.r1 + 1}`
    return `${name}!${first}${x.r1 === x.r2 && x.c1 === x.c2 ? '' : `:$${colName(x.c2)}$${x.r2 + 1}`}`
  })
  return each.length > 1 ? `(${each.join(',')})` : each[0]
}

/** The groups that the app can draw. */
export const DRAWN = /^(bar|line|area|pie|doughnut|scatter)Chart$/
/** The series that show. Those a person filtered out are kept in an extension. */
const series = (doc: Document) => all(doc, 'ser', 'series').filter(e => !above(e, 'ext'))
const isEx = (doc: Document) => doc.documentElement!.namespaceURI!.includes('chartex')

/** Turns a range that cannot be followed into the values that the file had for it. */
function freeze(f: Element) {
  const ref = f.parentNode as Element
  const within = ref.parentNode as Element
  const extension = above(f, 'ext')
  if (extension) return cut(extension)
  const cache = kids(ref).find(e => /Cache$/.test(e.localName!))
  const texts = cache ? all(cache, 'pt').map(p => down(p, 'v')?.textContent ?? '') : []
  if (within.localName === 'tx') {
    // A series takes the text itself, and a title takes a paragraph.
    if ((within.parentNode as Element).localName === 'ser') within.replaceChild(make(ref, 'v', {}, texts.join(' ')), ref)
    else writeTitleText(within, texts.join(' '))
    return
  }
  const literal = make(ref, ref.localName === 'numRef' ? 'numLit' : 'strLit')
  // Categories with several levels have no literal form, so the innermost level stays.
  const from = cache && (down(cache, 'lvl') ? [make(ref, 'ptCount', { val: down(cache, 'ptCount')?.getAttribute('val') ?? texts.length }), ...kids(down(cache, 'lvl')!, 'pt')] : kids(cache))
  for (const e of from ?? [make(ref, 'ptCount', { val: 0 })]) literal.appendChild(e)
  within.replaceChild(literal, ref)
}

const DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006/main'
/** Puts plain text in the `tx` of a title. */
export function writeTitleText(tx: Element, text: string) {
  const doc = tx.ownerDocument!
  const a = (name: string, ...children: (Element | string)[]) => {
    const e = doc.createElementNS(DRAWING, `a:${name}`)
    for (const x of children) e.appendChild(typeof x === 'string' ? doc.createTextNode(clean(x)) : x)
    return e
  }
  for (const e of kids(tx)) cut(e)
  tx.appendChild(make(tx, 'rich', {}, a('bodyPr'), a('lstStyle'), a('p', a('r', a('rPr'), a('t', text)))))
}

/** Reads a chart of a file. Null when it has nothing that this app could keep. */
export function takeIn(xml: string, resolve: (text: string) => ChartRef | null): { xml: string; refs: ChartRef[]; frozen: boolean; pivot: boolean; hidden: boolean } | null {
  const doc = parseXml(xml)
  const ex = isEx(doc)
  const pivot = all(doc, 'pivotSource').length > 0
  if (pivot) for (const e of all(doc, 'pivotSource', 'pivotFmts', 'pivotOptions', 'pivotOptions16')) cut(above(e, 'ext') ?? e)
  let frozen = false, hidden = false
  const live = new Map<Element, ChartRef>()
  for (const f of places(doc)) {
    const ref = resolve(f.textContent!)
    if (ref) { live.set(f, ref); continue }
    if (ex) return null
    if (!above(f, 'ext')) frozen = true
    else if (above(f, 'ser') && above(above(f, 'ser')!, 'ext')) hidden = true
    freeze(f)
  }
  if (!series(doc).length) return null
  // What was frozen can take other places out with it.
  return { xml: toXml(doc), refs: places(doc).map(f => live.get(f)!), frozen, pivot, hidden }
}

/** Takes out what read cells that no longer exist. Null when no series is left, and `lost` counts the series that went. */
export function dropRefs(xml: string, refs: ChartRef[], dead: Set<number>): { xml: string; refs: ChartRef[]; lost: number } | null {
  const doc = parseXml(xml)
  if (isEx(doc)) return null
  const list = places(doc)
  const before = series(doc).length
  const live = new Map(list.map((f, i) => [f, refs[i]]))
  for (const i of dead) {
    const f = list[i]
    const ser = above(f, 'ser')
    const role = ser ? above(f, 'val', 'yVal', 'bubbleSize') : undefined
    if (above(f, 'errBars')) cut(above(f, 'errBars'))
    else if (above(f, 'ext')) cut(above(f, 'ext'))
    else if (role) cut(ser)
    else if (ser) cut(above(f, 'tx', 'cat', 'xVal') ?? f)
    else if (above(f, 'title')) cut(above(f, 'title'))
    else freeze(f)
  }
  const after = series(doc).length
  // A type the app does not know may not work with fewer series, as a stock chart does not.
  if (!after || (after < before && kids(all(doc, 'plotArea')[0]).some(e => /Chart$/.test(e.localName!) && !DRAWN.test(e.localName!)))) return null
  tidy(doc)
  return { xml: toXml(doc), refs: places(doc).map(f => live.get(f)!), lost: before - after }
}

/** Takes out groups without series and the axes that only they used. Excel does not open a file with either. */
export function tidy(doc: Document) {
  const plot = all(doc, 'plotArea')[0]
  const groups = kids(plot).filter(e => /Chart$/.test(e.localName!))
  for (const g of groups) if (!kids(g, 'ser').length) cut(g)
  const used = new Set(kids(plot).filter(e => /Chart$/.test(e.localName!)).flatMap(g => kids(g, 'axId').map(a => a.getAttribute('val'))))
  for (const ax of kids(plot)) if (/Ax$/.test(ax.localName!) && !used.has(down(ax, 'axId')?.getAttribute('val') ?? null)) cut(ax)
}

/** Cells of a range as levels of points. Only categories have more than one level, the outermost first. */
export type ReadCells = (ref: ChartRef, vertical: boolean, hiddenToo: boolean) => CellView[][]

const many = (ref: ChartRef) => ref.areas.length > 1 || ref.areas.some(x => x.r2 > x.r1 && x.c2 > x.c1)
const upright = ({ areas: [x] }: ChartRef) => x.r2 > x.r1 || x.c1 === x.c2

/** Which way the points of every range go. A block of categories goes the way of its values. */
export function directions(doc: Document, refs: ChartRef[]): boolean[] {
  const list = places(doc)
  return refs.map((ref, i) => {
    if (!many(ref)) return upright(ref)
    const ser = above(list[i], 'ser')
    const values = ser && list.findIndex((f, k) => above(f, 'ser') === ser && above(f, 'val', 'yVal') && !above(f, 'ext') && refs[k])
    return upright(values !== undefined && values >= 0 ? refs[values] : ref)
  })
}

const escape = (text: string) => clean(text).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)
/** Where each kind of reference keeps its values, and whether they are numbers. */
const CACHES = new Map<string, [string, boolean]>([['numRef', ['numCache', true]], ['strRef', ['strCache', false]], ['multiLvlStrRef', ['multiLvlStrCache', false]], ['datalabelsRange', ['dlblRangeCache', false]], ['numDim', ['lvl', true]], ['strDim', ['lvl', false]]])

/** The XML with its ranges and, next to each, the values that programs show without calculating. */
export function putRefs(xml: string, refs: ChartRef[], read: ReadCells, made = new Map<string, string>()): string {
  const doc = parseXml(xml)
  const ways = directions(doc, refs)
  const every = !leavesHiddenOut(doc)
  // Points are written as text and go in at the end: as elements, a long range would take seconds.
  const insides: string[] = []
  const inside = (text: string) => `\uE000${insides.push(text) - 1}\uE001`
  places(doc).forEach((f, i) => {
    f.textContent = writeRef(refs[i])
    const owner = f.parentNode as Element
    const kind = owner.localName!
    const levels = () => read(refs[i], ways[i], every)
    if (kind === 'txData') { const v = down(owner, 'v'); if (v) v.textContent = clean(levels().flat().map(c => display(c)).join(' ')); return }
    const [cacheName, numeric] = CACHES.get(kind) ?? []
    if (!cacheName) return
    // Even in an extension, the points belong to the main namespace.
    const like = kind === 'datalabelsRange' ? doc.documentElement! : owner
    const p = like.prefix ? `${like.prefix}:` : ''
    const old = kids(owner, cacheName)
    const key = JSON.stringify([kind, p, writeRef(refs[i]), ways[i], every])
    const once = (build: () => string) => { let text = made.get(key); if (text === undefined) made.set(key, text = build()); return text }
    const text = (c: CellView) => (numeric ? (typeof c.v === 'number' && !c.e ? String(c.v) : null) : c.v === null ? null : display(c))
    const points = (level: CellView[], wrap: boolean) => level.map((c, idx) => { const t = text(c); return t === null ? '' : `<${p}pt idx="${idx}">${wrap ? `<${p}v>` : ''}${escape(t)}${wrap ? `</${p}v>` : ''}</${p}pt>` }).join('')
    const codeOf = (cells: CellView[][]) => cells.flat().find(c => c.v !== null)?.s?.numFmt ?? 'General'
    if (cacheName === 'lvl') {
      const cells = levels()
      for (const e of old) cut(e)
      for (const l of [...cells].reverse()) owner.appendChild(make(owner, 'lvl', { ptCount: Math.max(0, ...cells.map(x => x.length)), ...(numeric && { formatCode: codeOf(cells) }) }, inside(points(l, false))))
      return
    }
    const cache = make(owner, cacheName, {}, inside(once(() => {
      const cells = levels()
      const count = Math.max(0, ...cells.map(l => l.length))
      const total = `<${p}ptCount val="${count}"/>`
      if (kind === 'multiLvlStrRef') return total + [...cells].reverse().map(l => `<${p}lvl>${points(l, true)}</${p}lvl>`).join('')
      const flat = cells.length > 1 ? Array.from({ length: count }, (_, n): CellView => ({ v: cells.map(l => (l[n] ? display(l[n]) : '')).filter(Boolean).join(' ') })) : cells[0] ?? []
      return `${numeric ? `<${p}formatCode>${escape(codeOf(cells))}</${p}formatCode>` : ''}${total}${points(flat, true)}`
    })))
    if (old[0]) owner.replaceChild(cache, old[0])
    else owner.insertBefore(cache, f.nextSibling)
  })
  return toXml(doc).replace(/\uE000(\d+)\uE001/g, (all, n) => insides[Number(n)] ?? all)
}

/** False when a chart also shows the rows and columns that are hidden. */
export const leavesHiddenOut = (doc: Document) => { const e = all(doc, 'plotVisOnly')[0]; return !e || !/^(0|false)$/.test(e.getAttribute('val') ?? '1') }
export const onlyVisible = (xml: string) => leavesHiddenOut(parseXml(xml))

/** The title of a chart, or else the name the file gives it. */
export function chartName({ xml, frame, id }: Chart): string {
  const title = all(parseXml(xml), 'title').find(e => e.parentNode?.nodeName.split(':').pop() === 'chart')
  const text = title && (all(title, 't').map(e => e.textContent).join('') || all(title, 'v').map(e => e.textContent).join(' '))
  return (text?.trim() || (frame && all(parseXml(frame), 'cNvPr')[0]?.getAttribute('name')) || String(id)).replace(/\s+/g, ' ').slice(0, 80)
}
