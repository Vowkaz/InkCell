import JSZip from 'jszip'
import type { Element } from '@xmldom/xmldom'
import type { Chart, ChartAt, ChartPart, Corner, Snapshot } from '../shared/types.ts'
import { above, all, cut, down, kids, LAST_COL, LAST_ROW, make, MAX_CHARTS, parseXml, putRefs, type ReadCells, readRef, relAttributes, takeIn, toXml } from './chart-xml.ts'

/*
 * exceljs neither reads nor writes charts, and one of the valid ways to write a drawing makes it refuse the file.
 * So charts are taken from the package before it reads, and put in the package after it writes.
 */
const MAX_CHART = 2 * 1024 * 1024
const MAX_ALL = 10 * 1024 * 1024
const EMU = 9525
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const XDR = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing'
const PACKAGE_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships'
const DRAWING_MIME = 'application/vnd.openxmlformats-officedocument.drawing+xml'
const CHART_MIME = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml'
const CHARTEX = 'http://schemas.microsoft.com/office/drawing/2014/chartex'
const CHARTEX_REL = 'http://schemas.microsoft.com/office/2014/relationships/chartEx'
const CHARTEX_MIME = 'application/vnd.ms-office.chartex+xml'
/** What Excel gives columns and rows that have no size of their own, in pixels. */
const COL = 64, ROW = 20

/** Pixels of each column and row, as Excel shows them. Those that are hidden have none. */
interface Sizes { col: (c: number) => number; row: (r: number) => number }
interface Rel { type: string; target: string; external: boolean }

export interface TakenCharts {
  /** The file without its drawings, for exceljs. */
  data: Buffer
  charts: Map<string, Chart[]>
  theme?: string
  /** What the file hides, which the app shows, by tab. */
  hidden: Map<string, { rows: Set<number>; cols: Set<number> }>
  warnings: string[]
}

class Package {
  private byName = new Map<string, JSZip.JSZipObject>()
  private types?: { overrides: Map<string, string>; defaults: Map<string, string> }
  constructor(readonly zip: JSZip) { for (const f of Object.values(zip.files)) if (!f.dir) this.byName.set(f.name.replace(/^\//, '').toLowerCase(), f) }
  file(path: string) { return this.byName.get(path.toLowerCase()) }
  size(path: string) { return (this.file(path) as unknown as { _data?: { uncompressedSize?: number } })?._data?.uncompressedSize ?? 0 }
  async text(path: string) { const f = this.file(path); if (!f) throw new Error(`${path} is missing.`); return f.async('string') }
  async rels(path: string): Promise<Map<string, Rel>> {
    const out = new Map<string, Rel>()
    const at = path.lastIndexOf('/') + 1
    const file = `${path.slice(0, at)}_rels/${path.slice(at)}.rels`
    if (!this.file(file)) return out
    for (const e of kids(parseXml(await this.text(file)).documentElement!, 'Relationship')) {
      const external = e.getAttribute('TargetMode') === 'External'
      const target = e.getAttribute('Target') ?? ''
      out.set(e.getAttribute('Id') ?? '', { type: (e.getAttribute('Type') ?? ''), external, target: external ? target : join(path.slice(0, at), target) })
    }
    return out
  }
  async mime(path: string): Promise<string> {
    if (!this.types) {
      const root = parseXml(await this.text('[Content_Types].xml')).documentElement!
      const read = (name: string, key: string) => new Map(kids(root, name).map(e => [(e.getAttribute(key) ?? '').replace(/^\//, '').toLowerCase(), e.getAttribute('ContentType') ?? '']))
      this.types = { overrides: read('Override', 'PartName'), defaults: read('Default', 'Extension') }
    }
    return this.types.overrides.get(path.toLowerCase()) ?? this.types.defaults.get(path.split('.').at(-1)!.toLowerCase()) ?? 'application/octet-stream'
  }
}

function join(folder: string, target: string): string {
  const out: string[] = []
  for (const x of (target.startsWith('/') ? target : `${folder}${target}`).split('/')) { if (x === '..') out.pop(); else if (x && x !== '.') out.push(x) }
  return out.join('/')
}
const is = (rel: Rel | undefined, type: string) => !!rel && !rel.external && rel.type.toLowerCase().endsWith(`/${type.toLowerCase()}`)

async function findSheets(zip: Package) {
  const book = [...(await zip.rels('')).values()].find(r => is(r, 'officeDocument'))?.target ?? 'xl/workbook.xml'
  const root = parseXml(await zip.text(book)).documentElement!
  const rels = await zip.rels(book)
  const sheets = kids(down(root, 'sheets')!, 'sheet').map(e => ({ name: e.getAttribute('name') ?? '', rel: rels.get(relAttributes(e)[0]?.value ?? '') }))
  const theme = [...rels.values()].find(r => is(r, 'theme'))?.target
  return { root, sheets, theme }
}

const flag = (v: string | null | undefined) => v === '1' || v === 'true'
function readSizes(xml: string): { sizes: Sizes; hidden: { rows: Set<number>; cols: Set<number> } } {
  const attrs = (s: string) => Object.fromEntries([...s.matchAll(/(?<![\w:])([\w:]+)\s*=\s*["']([^"']*)["']/g)].map(m => [m[1], m[2]]))
  const base = attrs(/<(?:\w+:)?sheetFormatPr\b([^<>]*)/.exec(xml)?.[1] ?? '')
  const width = base.defaultColWidth ? Math.round(Number(base.defaultColWidth) * 7) : COL
  const height = base.defaultRowHeight ? Math.round(Number(base.defaultRowHeight) / .75) : ROW
  const cols = new Map<number, number>(), rows = new Map<number, number>()
  const hidden = { rows: new Set<number>(), cols: new Set<number>() }
  for (const [, s] of xml.matchAll(/<(?:\w+:)?col\s([^<>]*)>/g)) {
    const a = attrs(s)
    for (let c = Number(a.min) - 1; c < Math.min(Number(a.max), LAST_COL + 1); c++) {
      if (flag(a.hidden)) hidden.cols.add(c)
      cols.set(c, flag(a.hidden) ? 0 : a.width ? Math.round(Number(a.width) * 7) : width)
    }
  }
  for (const [, s] of xml.matchAll(/<(?:\w+:)?row\s([^<>]*)>/g)) {
    const a = attrs(s), r = Number(a.r) - 1
    if (flag(a.hidden)) hidden.rows.add(r)
    if (flag(a.hidden) || a.ht) rows.set(r, flag(a.hidden) ? 0 : Math.round(Number(a.ht) / .75))
  }
  return { sizes: { col: c => cols.get(c) ?? width, row: r => rows.get(r) ?? height }, hidden }
}

const sum = (size: (i: number) => number, from: number, to: number) => { let n = 0; for (let i = from; i < to; i++) n += size(i); return n }
/** The size between two corners. */
function between(from: Corner, to: Corner, s: Sizes) {
  const across = (size: (i: number) => number, a: number, b: number, da: number, db: number) => sum(size, a, b) + Math.min(db / EMU, size(b)) - Math.min(da / EMU, size(a))
  return { w: Math.round(across(s.col, from.c, to.c, from.dx, to.dx)), h: Math.round(across(s.row, from.r, to.r, from.dy, to.dy)) }
}
/** The cell some pixels after the start of another one. */
function walk(size: (i: number) => number, from: number, px: number, last: number): [number, number] {
  let i = from, left = Math.max(0, px)
  while (i < last && left >= size(i)) left -= size(i++)
  return [i, Math.round(left)]
}

const number = (e: Element | undefined, name: string) => Number(e?.getAttribute(name) ?? 0) || 0
function corner(e: Element | undefined): Corner {
  const n = (name: string, max: number) => Math.max(0, Math.min(max, Math.round(Number(down(e, name)?.textContent ?? 0) || 0)))
  return { r: n('row', LAST_ROW), c: n('col', LAST_COL), dx: n('colOff', 1e9), dy: n('rowOff', 1e9) }
}

/** Where an anchor puts what it holds. */
function place(anchor: Element, s: Sizes): { at: ChartAt; anchor?: Chart['anchor'] } {
  const from = corner(down(anchor, 'from'))
  const ext = down(anchor, 'ext')
  const size = { w: Math.round(number(ext, 'cx') / EMU), h: Math.round(number(ext, 'cy') / EMU) }
  if (anchor.localName === 'absoluteAnchor') {
    const pos = down(anchor, 'pos')
    const [c, dx] = walk(s.col, 0, number(pos, 'x') / EMU, LAST_COL), [r, dy] = walk(s.row, 0, number(pos, 'y') / EMU, LAST_ROW)
    return { at: { r, c, dx, dy, ...size } }
  }
  const at = { r: from.r, c: from.c, dx: Math.round(Math.min(from.dx / EMU, s.col(from.c))), dy: Math.round(Math.min(from.dy / EMU, s.row(from.r))) }
  if (anchor.localName === 'oneCellAnchor') return { at: { ...at, ...size } }
  const to = corner(down(anchor, 'to'))
  if (to.r < from.r || to.c < from.c) return { at: { ...at, w: 480, h: 288 } }
  return { at: { ...at, ...between(from, to, s) }, anchor: { from, to, ...(anchor.getAttribute('editAs') && { as: anchor.getAttribute('editAs')! }) } }
}

/** The place of a chart inside a group of shapes, whose own scale can differ from the sheet's. */
function placeInGroup(anchor: Element, frame: Element, s: Sizes): ChartAt {
  const { at } = place(anchor, s)
  const group = kids(anchor, 'grpSp')[0]
  const box = down(group, 'grpSpPr', 'xfrm'), own = down(frame, 'xfrm')
  const [zero, full] = [down(box, 'chOff'), down(box, 'chExt')]
  const fx = at.w / (number(full, 'cx') || 1), fy = at.h / (number(full, 'cy') || 1)
  if (!number(down(own, 'ext'), 'cx') || !full) return at
  const [c, dx] = walk(s.col, at.c, at.dx + (number(down(own, 'off'), 'x') - number(zero, 'x')) * fx, LAST_COL)
  const [r, dy] = walk(s.row, at.r, at.dy + (number(down(own, 'off'), 'y') - number(zero, 'y')) * fy, LAST_ROW)
  return { r, c, dx, dy, w: Math.round(number(down(own, 'ext'), 'cx') * fx), h: Math.round(number(down(own, 'ext'), 'cy') * fy) }
}

/** The files a chart needs. What it cannot have, such as something outside the file, goes with every mention of it. */
async function takeParts(zip: Package, path: string, xml: string, room: { left: number }, depth = 0): Promise<{ xml: string; parts: ChartPart[] }> {
  const parts: ChartPart[] = []
  for (const [id, rel] of await zip.rels(path)) {
    const known = ['chartStyle', 'chartColorStyle', 'image', 'themeOverride', 'chartUserShapes'].some(t => is(rel, t))
    if (!known || !zip.file(rel.target) || depth > 2 || zip.size(rel.target) > room.left) continue
    const mime = await zip.mime(rel.target)
    let data = await zip.file(rel.target)!.async('nodebuffer')
    let inner: ChartPart[] = []
    if (/xml$/.test(mime)) {
      const got = await takeParts(zip, rel.target, data.toString('utf8'), room, depth + 1)
      data = Buffer.from(got.xml)
      inner = got.parts
    }
    room.left -= data.length
    if (room.left < 0) continue
    parts.push({ id, rel: rel.type, path: rel.target, mime, data: data.toString('base64'), ...(inner.length && { parts: inner }) })
  }
  const doc = parseXml(xml)
  const kept = new Set(parts.map(p => p.id))
  let changed = false
  for (const e of Array.from(doc.getElementsByTagNameNS('*', '*'))) {
    if (!relAttributes(e).some(a => a.value && !kept.has(a.value))) continue
    changed = true
    const fill = e.localName === 'blip' ? above(e, 'blipFill') : undefined
    if (fill) fill.parentNode!.replaceChild(e.ownerDocument!.createElementNS(e.namespaceURI, e.prefix ? `${e.prefix}:noFill` : 'noFill'), fill)
    else cut(e)
  }
  return { xml: changed ? toXml(doc) : xml, parts }
}

const sizeOf = (c: Chart) => { const of = (p: ChartPart): number => p.data.length * .75 + (p.parts ?? []).reduce((n, x) => n + of(x), 0); return Buffer.byteLength(c.xml) + (c.frame?.length ?? 0) + (c.parts ?? []).reduce((n, p) => n + of(p), 0) }

/** Takes the charts out of an .xlsx file, along with what the person should know about them. */
export async function readCharts(data: Buffer): Promise<TakenCharts> {
  const nothing: TakenCharts = { data, charts: new Map(), hidden: new Map(), warnings: [] }
  let zip: Package
  try { zip = new Package(await JSZip.loadAsync(data)) } catch { return nothing }
  if (!Object.keys(zip.zip.files).some(f => /(^|\/)(drawings\/[^/]+\.xml|chartsheets\/[^/]+)$/i.test(f))) return nothing
  try { return await take(zip) } catch (e) {
    console.error(e)
    return { ...nothing, warnings: ['The charts of this file could not be read and were left out.'] }
  }
}

async function take(zip: Package): Promise<TakenCharts> {
  const { root, sheets, theme } = await findSheets(zip)
  const tabs = sheets.filter(s => is(s.rel, 'worksheet')).map(s => s.name)
  const defined = kids(down(root, 'definedNames') ?? root, 'definedName').map(e => ({ name: e.getAttribute('name')?.toLowerCase(), tab: e.getAttribute('localSheetId') ? sheets[Number(e.getAttribute('localSheetId'))]?.name : undefined, means: e.textContent ?? '' }))
  const charts = new Map<string, Chart[]>()
  const hidden: TakenCharts['hidden'] = new Map()
  const warnings = new Set<string>()
  const counts = new Map<string, number>()
  const note = (text: string) => counts.set(text, (counts.get(text) ?? 0) + 1)
  let [id, room] = [1, MAX_ALL]

  for (const { name, rel } of sheets) {
    if (is(rel, 'chartsheet')) { warnings.add(`"${name}" has only a chart and was left out.`); continue }
    if (!rel || !zip.file(rel.target)) continue
    const drawing = [...(await zip.rels(rel.target)).values()].find(r => is(r, 'drawing'))?.target
    const { sizes, hidden: own } = readSizes(await zip.text(rel.target))
    if (own.rows.size || own.cols.size) hidden.set(name, own)
    if (!drawing || !zip.file(drawing)) continue
    const resolve = (text: string) => readRef(text, tabs, (n, tab) => { const same = defined.filter(d => d.name === n.toLowerCase()); return (same.find(d => d.tab === (tab ?? name)) ?? same.find(d => !d.tab))?.means })
    const list: Chart[] = []
    let doc
    try { doc = parseXml(await zip.text(drawing)).documentElement! } catch { warnings.add('The charts of this file could not be read and were left out.'); continue }
    const rels = await zip.rels(drawing)
    for (const anchor of kids(doc)) {
      const frames = all(anchor, 'graphicFrame').filter(f => !above(f, 'Fallback'))
      if (all(anchor, 'pic').length) warnings.add('Images were left out.')
      if (all(anchor, 'sp', 'cxnSp').some(e => !above(e, 'Fallback'))) warnings.add('Shapes and text boxes were left out.')
      for (const f of frames) {
        const link = all(f, 'chart').flatMap(relAttributes)[0]?.value
        const target = link ? rels.get(link) : undefined
        if (!is(target, 'chart') && !is(target, 'chartEx')) continue
        if (id > MAX_CHARTS || zip.size(target!.target) > Math.min(MAX_CHART, room)) { note(`Charts in "${name}" over the limit, which were left out`); continue }
        try {
          const left = { left: Math.min(MAX_CHART, room) }
          const { xml, parts } = await takeParts(zip, target!.target, await zip.text(target!.target), left)
          const got = takeIn(xml, resolve)
          if (!got) throw new Error('Nothing to keep.')
          const grouped = !!above(f, 'grpSp')
          const where = grouped ? { at: placeInGroup(anchor, f, sizes) } : place(anchor, sizes)
          // A newer kind of chart comes with a stand-in for programs that do not know it. Both stay.
          const frame = above(f, 'AlternateContent') ?? f
          for (const a of Array.from(doc.attributes)) if (a.prefix === 'xmlns' && !frame.hasAttribute(a.name)) frame.setAttributeNS('http://www.w3.org/2000/xmlns/', a.name, a.value)
          const chart: Chart = { id, ...where, refs: got.refs, xml: got.xml, ...(parts.length && { parts }), frame: toXml(frame) }
          chart.at.w = Math.max(20, Math.min(4000, chart.at.w)); chart.at.h = Math.max(20, Math.min(4000, chart.at.h))
          const size = sizeOf(chart)
          if (size > Math.min(MAX_CHART, room)) { note(`Charts in "${name}" over the limit, which were left out`); continue }
          room -= size; id++
          list.push(chart)
          if (got.pivot) note(`Pivot charts in "${name}" that became normal charts, because pivot tables are not kept`)
          if (got.frozen) note(`Charts in "${name}" that keep their last values, because their data comes from another file or a name that moves`)
          if (got.hidden) note(`Charts in "${name}" that lost series hidden by a filter, because their data could not be followed`)
          if (grouped) note(`Charts in "${name}" taken out of a group of shapes`)
        } catch { note(`Charts in "${name}" that could not be read and were left out`) }
      }
    }
    if (list.length) charts.set(name, list)
    zip.zip.file(zip.file(drawing)!.name, `<xdr:wsDr xmlns:xdr="${XDR}"></xdr:wsDr>`)
  }
  let look: string | undefined
  if (charts.size && theme && zip.file(theme)) {
    try { look = (await takeParts(zip, theme, await zip.text(theme), { left: 0 })).xml } catch { /* the usual theme does */ }
  }
  return { data: await zip.zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' }), charts, hidden, ...(look && { theme: look }), warnings: [...warnings, ...[...counts].map(([text, n]) => `${text}: ${n}.`)] }
}

const FRAME = `<xdr:graphicFrame xmlns:xdr="${XDR}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="0" name=""/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="${REL}" r:id=""/></a:graphicData></a:graphic></xdr:graphicFrame>`

/** Puts the charts of a workbook in the .xlsx file made from it. */
export async function writeCharts(file: Buffer, snap: Snapshot, read: ReadCells): Promise<Buffer> {
  if (!snap.tabs.some(t => t.charts?.length)) return file
  const zip = new Package(await JSZip.loadAsync(file))
  const { sheets } = await findSheets(zip)
  const types: string[] = []
  let count = 0
  // Everything that links here sits one folder below xl, and exceljs does not follow paths from the root.
  const rels = (list: { id: string; type: string; target: string }[]) => {
    const doc = parseXml(`<Relationships xmlns="${PACKAGE_RELS}"/>`)
    for (const x of list) doc.documentElement!.appendChild(make(doc.documentElement!, 'Relationship', { Id: x.id, Type: x.type, Target: x.target.replace(/^xl\//, '../') }))
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${toXml(doc)}`
  }
  const relsPath = (path: string) => path.replace(/([^/]+)$/, '_rels/$1.rels')
  const add = (path: string, mime: string, data: string | Buffer, links: Parameters<typeof rels>[0]) => {
    zip.zip.file(path, data)
    if (links.length) zip.zip.file(relsPath(path), rels(links))
    types.push(`<Override PartName="/${path}" ContentType="${mime.replace(/[^\w.+/-]/g, '')}"/>`)
  }
  const addParts = (parts: ChartPart[] = []): Parameters<typeof rels>[0] => parts.map(p => {
    const m = /^xl\/(charts|drawings|media|theme)\/([a-z]+)\d*\.([a-z0-9]{1,5})$/i.exec(p.path)
    const path = m ? `xl/${m[1]}/${m[2]}${++count}.${m[3]}` : `xl/charts/part${++count}.${/xml$/.test(p.mime) ? 'xml' : 'bin'}`
    add(path, p.mime, Buffer.from(p.data, 'base64'), addParts(p.parts))
    return { id: p.id, type: p.rel, target: path }
  })

  /** Charts often read the same cells, such as the categories. */
  const made = new Map<string, string>()
  for (const [i, tab] of snap.tabs.entries()) {
    if (!tab.charts?.length) continue
    const sheet = sheets[i].rel!.target
    const xml = await zip.text(sheet)
    const { sizes } = readSizes(xml)
    const drawing = parseXml(`<xdr:wsDr xmlns:xdr="${XDR}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"/>`)
    const top = drawing.documentElement!
    const links: Parameters<typeof rels>[0] = []
    let shape = 1
    for (const chart of tab.charts) {
      const ex = chart.xml.includes(CHARTEX) && parseXml(chart.xml).documentElement!.namespaceURI === CHARTEX
      const path = `xl/charts/${ex ? 'chartEx' : 'chart'}${++count}.xml`
      add(path, ex ? CHARTEX_MIME : CHART_MIME, putRefs(chart.xml, chart.refs, read, made), addParts(chart.parts))
      const id = `rId${links.push({ id: `rId${links.length + 1}`, type: ex ? CHARTEX_REL : `${REL}/chart`, target: path })}`
      const frame = drawing.importNode(parseXml(chart.frame ?? FRAME).documentElement!, true) as Element
      for (const e of all(frame, 'chart')) for (const a of relAttributes(e)) a.value = id
      for (const e of all(frame, 'cNvPr')) {
        for (const x of kids(e).filter(x => /^hlink/.test(x.localName!))) cut(x)
        e.setAttribute('id', String(++shape))
        if (!e.getAttribute('name')) e.setAttribute('name', `Chart ${chart.id}`)
      }
      top.appendChild(anchored(top, chart, frame, sizes))
    }
    const path = `xl/drawings/drawing${++count}.xml`
    add(path, DRAWING_MIME, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${toXml(drawing)}`, links)
    const known = [...await zip.rels(sheet)].map(([id, r]) => ({ id, type: r.type, target: r.target, external: r.external }))
    const link = `rId${Math.max(0, ...known.map(k => Number(/\d+$/.exec(k.id)?.[0] ?? 0))) + 1}`
    const doc = parseXml(rels(known.filter(k => !k.external).concat({ id: link, type: `${REL}/drawing`, target: path, external: false })))
    for (const k of known.filter(k => k.external)) doc.documentElement!.appendChild(make(doc.documentElement!, 'Relationship', { Id: k.id, Type: k.type, Target: k.target, TargetMode: 'External' }))
    zip.zip.file(relsPath(sheet), toXml(doc))
    // The order of what a sheet holds is fixed, and these come after a drawing.
    const tag = `<drawing xmlns:r="${REL}" r:id="${link}"/>`
    const next = /<(legacyDrawing|legacyDrawingHF|drawingHF|picture|oleObjects|controls|webPublishItems|tableParts|extLst)\b/.exec(xml)
    const at = next ? next.index : xml.lastIndexOf('</worksheet>')
    zip.zip.file(sheet, xml.slice(0, at) + tag + xml.slice(at))
  }
  const listed = await zip.text('[Content_Types].xml')
  zip.zip.file('[Content_Types].xml', listed.replace('</Types>', `${types.join('')}</Types>`))
  return zip.zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

/** The corners of the file if they still give the chart its size, or else its cell and size. */
function anchored(top: Element, { at, anchor }: Chart, frame: Element, s: Sizes): Element {
  const at4 = (name: string, x: Corner) => make(top, name, {}, make(top, 'col', {}, String(x.c)), make(top, 'colOff', {}, String(x.dx)), make(top, 'row', {}, String(x.r)), make(top, 'rowOff', {}, String(x.dy)))
  const data = make(top, 'clientData')
  if (anchor) {
    const size = between(anchor.from, anchor.to, s)
    if (Math.abs(size.w - at.w) <= 2 && Math.abs(size.h - at.h) <= 2) return make(top, 'twoCellAnchor', anchor.as ? { editAs: anchor.as } : {}, at4('from', anchor.from), at4('to', anchor.to), frame, data)
  }
  // Some programs go by the size that the frame repeats, which is the old one.
  const own = kids(frame, 'xfrm')[0]
  for (const [e, x, y] of [[down(own, 'off'), 'x', 'y'], [down(own, 'ext'), 'cx', 'cy']] as const) { e?.setAttribute(x, x === 'cx' ? String(at.w * EMU) : '0'); e?.setAttribute(y, y === 'cy' ? String(at.h * EMU) : '0') }
  const inside = (px: number, size: number) => Math.max(0, Math.min(Math.round(px), size - 1)) * EMU
  return make(top, 'oneCellAnchor', {}, at4('from', { r: at.r, c: at.c, dx: inside(at.dx, s.col(at.c)), dy: inside(at.dy, s.row(at.r)) }), make(top, 'ext', { cx: at.w * EMU, cy: at.h * EMU }), frame, data)
}
