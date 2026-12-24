import type { Document, Element } from '@xmldom/xmldom'
import { z } from 'zod'
import { CHART_LIGHT } from '../shared/chart-colors.ts'
import type { ChartRef } from '../shared/types.ts'
import { above, all, clean, cut, down, DRAWN, kids, make, parseXml, places, tidy, toXml, writeRef, writeTitleText } from './chart-xml.ts'

/*
 * Makes and changes charts for scripts. A new chart is a blank one that gets the same changes as any other,
 * so there is one way to write each part. Excel repairs a file whose elements are out of order: always add them with `put`.
 */
const Range = z.string().min(1).max(300)
const Words = z.string().max(300)
const Series = z.strictObject({ name: Words.optional(), categories: Range.optional(), values: Range })
const Look = {
  categories: Range, stacked: z.union([z.boolean(), z.literal('percent')]), colors: z.array(z.string().regex(/^#[0-9a-f]{6}$/i, 'must look like "#257de0"').nullable()).max(200),
  labels: z.union([z.boolean(), z.literal('percent')]), legend: z.union([z.literal(false), z.enum(['right', 'left', 'top', 'bottom'])]),
  categoryTitle: Words.nullable(), valueTitle: Words.nullable(),
  at: z.string().regex(/^[A-Z]{1,3}[1-9]\d{0,6}$/i, 'must be a cell, such as "F2"'), width: z.number().min(120).max(4000), height: z.number().min(80).max(4000),
}
const Type = z.enum(['columns', 'bars', 'lines', 'area', 'pie'])
const New = z.strictObject({ type: Type, title: Words.min(1), series: z.array(Series).min(1).max(100), ...z.object(Look).partial().shape })
const Edit = z.strictObject({ type: Type, title: Words.nullable(), series: z.array(Series).min(1).max(100), ranges: z.record(z.string(), Range), ...Look }).partial()
export type NewChart = z.infer<typeof New>
export type ChartEdit = z.infer<typeof Edit>
type Kind = z.infer<typeof Type>

function check<T>(shape: z.ZodType<T>, v: unknown, what: string): T {
  const r = shape.safeParse(v)
  if (r.success) return r.data
  const { path, message } = r.error.issues[0]
  throw new Error(`${what}: ${path.length ? `${path.join('.')} ` : ''}${message}`)
}
export const readNew = (v: unknown) => check(New, v, 's.chart')
export const readEdit = (v: unknown) => {
  const out = check(Edit, v, 's.editChart')
  if (!Object.keys(out).length) throw new Error('s.editChart needs something to change.')
  return out
}

/** What the workbook knows about a range. */
export interface Cells { ref: (text: string) => ChartRef; numeric: (ref: ChartRef) => boolean; points: (ref: ChartRef) => number }
export interface Written { xml: string; refs: ChartRef[]; lost: string[] }

const A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const C = 'http://schemas.openxmlformats.org/drawingml/2006/chart'
const ORDER = {
  chart: 'title autoTitleDeleted pivotFmts view3D floor sideWall backWall plotArea legend plotVisOnly dispBlanksAs showDLblsOverMax extLst',
  plot: 'layout group axis dTable spPr extLst',
  group: 'barDir scatterStyle wireframe grouping varyColors ser dLbls dropLines hiLowLines upDownBars gapWidth gapDepth overlap serLines marker smooth firstSliceAng holeSize bubbleScale showNegBubbles sizeRepresents shape axId extLst',
  ser: 'idx order tx spPr invertIfNegative pictureOptions marker explosion dPt dLbls trendline errBars cat xVal val yVal smooth shape bubbleSize bubble3D extLst',
  axis: 'axId scaling delete axPos majorGridlines minorGridlines title numFmt majorTickMark minorTickMark tickLblPos spPr txPr crossAx crosses crossesAt crossBetween auto lblAlgn lblOffset baseTimeUnit majorUnit majorTimeUnit minorUnit minorTimeUnit dispUnits tickLblSkip tickMarkSkip noMultiLvlLbl extLst',
  scaling: 'logBase orientation max min extLst',
  marker: 'symbol size spPr extLst',
  point: 'idx invertIfNegative marker bubble3D explosion spPr pictureOptions extLst',
  shape: 'xfrm custGeom prstGeom noFill solidFill gradFill blipFill pattFill grpFill ln effectLst effectDag scene3d sp3d extLst',
  title: 'tx layout overlay spPr txPr extLst',
}
/** Adds a child where the format wants it, after others of its kind. */
function put(parent: Element, child: Element, order: keyof typeof ORDER): Element {
  const names = ORDER[order].split(' ')
  const rank = (e: Element) => names.indexOf(order === 'plot' && /Chart$/.test(e.localName!) ? 'group' : order === 'plot' && /Ax$/.test(e.localName!) ? 'axis' : e.localName!)
  parent.insertBefore(child, kids(parent).find(e => rank(e) > rank(child)) ?? null)
  return child
}
const set = (parent: Element, name: string, val: string | number, order: keyof typeof ORDER) => { cut(down(parent, name)); return put(parent, make(parent, name, { val }), order) }
const ensure = (parent: Element, name: string, order: keyof typeof ORDER) => down(parent, name) ?? put(parent, make(parent, name), order)
const val = (e: Element | undefined, ...path: string[]) => down(e, ...path)?.getAttribute('val') ?? undefined

const draw = (like: Element, name: string, attributes: Record<string, string | number> = {}) => {
  const e = like.ownerDocument!.createElementNS(A, `a:${name}`)
  for (const [k, v] of Object.entries(attributes)) e.setAttribute(k, String(v))
  return e
}
const FILLS = ['noFill', 'solidFill', 'gradFill', 'blipFill', 'pattFill', 'grpFill']
const fillOf = (props: Element | undefined) => props && kids(props).find(e => FILLS.includes(e.localName!))
function setFill(props: Element, fill: string | Element) {
  for (const e of kids(props)) if (FILLS.includes(e.localName!)) cut(e)
  if (typeof fill === 'string') { const solid = draw(props, 'solidFill'); solid.appendChild(draw(props, 'srgbClr', { val: fill.slice(1).toUpperCase() })); fill = solid }
  if (props.localName === 'ln') props.insertBefore(fill, props.firstChild)
  else put(props, fill, 'shape')
}

const groupsOf = (doc: Document) => kids(all(doc, 'plotArea')[0]).filter(e => /Chart$/.test(e.localName!))
const axesOf = (doc: Document) => kids(all(doc, 'plotArea')[0]).filter(e => /Ax$/.test(e.localName!))
const isLine = (g: Element) => /^(line|scatter)Chart$/.test(g.localName!)
const isRound = (g: Element) => /^(pie|doughnut)Chart$/.test(g.localName!)
const FILE_KIND: Record<string, Kind> = { lineChart: 'lines', areaChart: 'area', pieChart: 'pie' }
function kindOf(doc: Document): Kind | undefined {
  const [g, ...more] = groupsOf(doc)
  if (!g || more.length) return
  return g.localName === 'barChart' ? (val(g, 'barDir') === 'bar' ? 'bars' : 'columns') : FILE_KIND[g.localName!]
}

function parts(kind: Kind): string {
  const pair = '<c:axId val="500001"/><c:axId val="500002"/>'
  const bars = kind === 'bars'
  const group = kind === 'pie' ? '<c:pieChart><c:varyColors val="1"/><c:firstSliceAng val="0"/></c:pieChart>'
    : kind === 'lines' ? `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/><c:marker val="1"/>${pair}</c:lineChart>`
    : kind === 'area' ? `<c:areaChart><c:grouping val="standard"/><c:varyColors val="0"/>${pair}</c:areaChart>`
    : `<c:barChart><c:barDir val="${bars ? 'bar' : 'col'}"/><c:grouping val="clustered"/><c:varyColors val="0"/><c:gapWidth val="60"/>${pair}</c:barChart>`
  if (kind === 'pie') return group
  const line = (color: string) => `<c:spPr><a:ln w="9525"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:ln></c:spPr>`
  return `${group}<c:catAx><c:axId val="500001"/><c:scaling><c:orientation val="${bars ? 'maxMin' : 'minMax'}"/></c:scaling><c:delete val="0"/><c:axPos val="${bars ? 'l' : 'b'}"/><c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="low"/>${line('A6A6A6')}<c:crossAx val="500002"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>`
    + `<c:valAx><c:axId val="500002"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${bars ? 'b' : 'l'}"/><c:majorGridlines>${line('D9D9D9')}</c:majorGridlines><c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr><c:crossAx val="500001"/><c:crosses val="${bars ? 'max' : 'autoZero'}"/><c:crossBetween val="${kind === 'area' ? 'midCat' : 'between'}"/></c:valAx>`
}
const wrap = (inside: string) => `<c:chartSpace xmlns:c="${C}" xmlns:a="${A}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><c:roundedCorners val="0"/><c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:layout/>${inside}</c:plotArea><c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart></c:chartSpace>`

export function createChart(o: NewChart, cells: Cells): Written {
  const legend = o.legend ?? (o.series.length > 1 || o.type === 'pie' ? 'bottom' as const : false)
  return write(wrap(parts(o.type)), [], { ...o, legend }, cells, true)
}
export const editChart = (xml: string, refs: ChartRef[], o: ChartEdit, cells: Cells) => write(xml, refs, o, cells)

function write(xml: string, refs: ChartRef[], o: ChartEdit, cells: Cells, fresh = false): Written {
  const doc = parseXml(xml)
  const plot = all(doc, 'plotArea')[0]
  if (!plot || doc.documentElement!.namespaceURI!.includes('chartex')) throw new Error('This kind of chart can only be moved, resized, deleted or given other ranges. Make a new one with s.chart and take this one out with s.removeChart.')
  const chart = plot.parentNode as Element
  /** Which cells each place reads. New places are added, and the order comes from the XML at the end. */
  const live = new Map(places(doc).map((f, i) => [f, refs[i]]))
  let lost: string[] = []
  const now = kindOf(doc)
  const series = () => groupsOf(doc).flatMap(g => kids(g, 'ser'))
  // Taken before anything changes: a chart in our colours goes on in our colours.
  const ours = fresh || (series().length > 0 && series().every(s => { const list = kids(s, 'dPt'); return (list.length ? list : [s]).every(e => used(e) !== undefined) }))

  if (o.type && o.type !== now) {
    if (now && /^(columns|bars)$/.test(now) && /^(columns|bars)$/.test(o.type)) turn(doc, o.type === 'bars')
    else lost = rebuild(doc, o.type, (o.series ?? series()).length)
  }
  const groups = groupsOf(doc)
  const deep = (['series', 'categories', 'stacked', 'colors', 'labels'] as const).find(k => o[k] !== undefined)
  if (deep && !groups.every(g => DRAWN.test(g.localName!))) throw new Error(`${deep} cannot change in this kind of chart. Give it a type too, and it is made again as that type.`)

  const reference = (ref: ChartRef, numeric: boolean, like: Element) => {
    const f = make(like, 'f', {}, writeRef(ref))
    live.set(f, ref)
    const wide = ref.areas.some(x => x.r2 > x.r1 && x.c2 > x.c1)
    return make(like, wide ? 'multiLvlStrRef' : numeric ? 'numRef' : 'strRef', {}, f)
  }
  const fill = (ser: Element, name: string, ref: ChartRef, numeric: boolean) => { cut(down(ser, name)); put(ser, make(ser, name, {}, reference(ref, numeric, ser)), 'ser') }
  const role = (ser: Element, what: 'cat' | 'val') => (/^(scatter|bubble)Chart$/.test((ser.parentNode as Element).localName!) ? { cat: 'xVal', val: 'yVal' }[what] : what)
  const setValues = (ser: Element, text: string) => {
    const ref = cells.ref(text)
    if (ref.areas.some(x => x.r2 > x.r1 && x.c2 > x.c1)) throw new Error(`"${text}" has several rows and columns. Each series takes one column or one row of values.`)
    fill(ser, role(ser, 'val'), ref, true)
  }
  const setCategories = (ser: Element, text: string) => { const ref = cells.ref(text); fill(ser, role(ser, 'cat'), ref, cells.numeric(ref)) }
  const setName = (ser: Element, text: string) => {
    cut(down(ser, 'tx'))
    if (!text) return
    // Text such as Q1 is also a cell, so a cell needs its tab.
    let ref: ChartRef | undefined
    if (/![$A-Z]+[$\d]+$/i.test(text)) { try { ref = cells.ref(text) } catch { /* a name like any other */ } }
    put(ser, make(ser, 'tx', {}, ref ? reference(ref, false, ser) : make(ser, 'v', {}, clean(text))), 'ser')
  }

  if (o.series) {
    const old = series()
    const reads = (ser: Element) => { const f = [...live.keys()].find(f => above(f, role(ser, 'val')) && above(f, 'ser') === ser && !above(f, 'ext')); return f && writeRef(live.get(f)!) }
    const wanted = o.series.map(s => writeRef(cells.ref(s.values)))
    const free = new Set(old)
    // The same values are the same series. What is left goes by position, and keeps its looks too.
    const found: (Element | undefined)[] = wanted.map(w => { const s = old.find(x => free.has(x) && reads(x) === w); if (s) free.delete(s); return s })
    wanted.forEach((_, i) => { if (!found[i] && old[i] && free.has(old[i])) { found[i] = old[i]; free.delete(old[i]) } })
    const model = down(old[0], old[0] ? role(old[0], 'cat') : 'cat')
    const shared = model && [...live.keys()].find(f => above(f, model.localName!) === model && !above(f, 'ext'))
    const common = shared && live.get(shared)
    // Series that a person filtered out stay in the file, and count too.
    const unseen = all(doc, 'ser').filter(s => above(s, 'ext'))
    let id = Math.max(-1, ...[...old, ...unseen].map(s => Number(val(s, 'idx') ?? 0)))
    for (const s of free) cut(s)
    const taken = new Set(old.filter(s => !free.has(s)).map(used))
    o.series.forEach((s, i) => {
      let ser = found[i]
      if (!ser) {
        ser = put(groups[0], make(groups[0], 'ser', {}), 'group')
        put(ser, make(ser, 'idx', { val: ++id }), 'ser')
        const color = CHART_LIGHT.find(c => !taken.has(c))
        if (ours && color) { taken.add(color); paint(ser, color) }
        // Without this, programs draw curves.
        if (isLine(groups[0])) put(ser, make(ser, 'smooth', { val: 0 }), 'ser')
        if (isLine(groups[0]) && ours) dots(ser, cells.points(cells.ref(s.values)) <= 40, color)
        if (isLine(groups[0]) && old[0] && bare(old[0])) { const ln = draw(ser, 'ln'); ln.appendChild(draw(ser, 'noFill')); cut(down(ser, 'spPr')); ensure(ser, 'spPr', 'ser').appendChild(ln); dots(ser, true, ours ? color : undefined) }
        if (common && !s.categories && !o.categories) fill(ser, role(ser, 'cat'), common, cells.numeric(common))
      } else (ser.parentNode as Element).insertBefore(ser, kids(ser.parentNode as Element).filter(e => e.localName === 'ser').at(-1)!.nextSibling)
      if (!found[i] || reads(ser) !== wanted[i]) setValues(ser, s.values)
      if (s.name !== undefined) setName(ser, s.name)
      if (s.categories) setCategories(ser, s.categories)
      set(ser, 'order', i, 'ser')
    })
    unseen.forEach((s, i) => down(s, 'order')?.setAttribute('val', String(o.series!.length + i)))
  }
  if (o.categories) for (const s of series()) setCategories(s, o.categories)
  // A pie of a file can have more series, which no program shows, and its other parts can still change.
  if ((o.series || o.type) && series().length > 1 && groups.some(g => g.localName === 'pieChart')) throw new Error('A pie shows one series. Give it one, or use another type.')

  if (ours && o.type) for (const s of series()) {
    const round = isRound(s.parentNode as Element)
    if (round && !kids(s, 'dPt').length) CHART_LIGHT.forEach((c, i) => paintPoint(s, i, c))
  }
  if (o.stacked !== undefined) stack(doc, o.stacked)
  if (o.colors) {
    const list = series()
    const round = isRound(groups[0])
    if (!round && o.colors.length > list.length) throw new Error(`There are ${o.colors.length} colors for ${list.length} series.`)
    o.colors.forEach((c, i) => { if (c) { if (round) for (const s of list) paintPoint(s, i, c); else { paint(list[i], c); dots(list[i], undefined, c) } } })
  }
  if (o.labels !== undefined) label(doc, o.labels)
  if (o.title !== undefined) { setTitle(chart, o.title, 'chart'); set(chart, 'autoTitleDeleted', o.title ? 0 : 1, 'chart') }
  for (const [key, category] of [['categoryTitle', true], ['valueTitle', false]] as const) {
    const text = o[key]
    if (text === undefined) continue
    const [x, y] = mainAxes(doc)
    const axis = category ? x : y
    if (!axis) { if (text) throw new Error(`This chart has no axes for ${key}.`); continue }
    setTitle(axis, text, 'axis')
  }
  if (o.legend !== undefined) {
    if (o.legend === false) cut(down(chart, 'legend'))
    else {
      const l = ensure(chart, 'legend', 'chart')
      // A place chosen by hand would win over the new side.
      cut(down(l, 'layout')); cut(down(l, 'legendPos'))
      l.insertBefore(make(l, 'legendPos', { val: o.legend[0] }), l.firstChild)
      if (!down(l, 'overlay')) l.insertBefore(make(l, 'overlay', { val: 0 }), kids(l).find(e => /^(spPr|txPr|extLst)$/.test(e.localName!)) ?? null)
    }
  }
  tidy(doc)
  return { xml: toXml(doc), refs: places(doc).map(f => live.get(f)!), lost }
}

/** The colour of ours that a series or point has, if any. */
function used(e: Element): string | undefined {
  const props = down(e, 'spPr')
  const own = fillOf(props) ?? fillOf(down(props, 'ln'))
  const hex = `#${val(own, 'srgbClr')?.toLowerCase()}`
  return CHART_LIGHT.includes(hex) ? hex : undefined
}
/** The axis of the categories and the one of the values, of the first group. */
function mainAxes(doc: Document): [Element?, Element?] {
  const [a, b] = kids(groupsOf(doc)[0] ?? all(doc, 'plotArea')[0], 'axId').map(x => axesOf(doc).find(ax => val(ax, 'axId') === x.getAttribute('val')))
  return a?.localName === 'valAx' && b && b.localName !== 'valAx' ? [b, a] : [a, b]
}

/** A series of dots, whose line was made invisible. */
const bare = (ser: Element) => !!down(ser, 'spPr', 'ln', 'noFill')
function paint(ser: Element, fill: string | Element) {
  const props = ensure(ser, 'spPr', 'ser')
  if (!isLine(ser.parentNode as Element)) return setFill(props, fill)
  let ln = down(props, 'ln')
  // Only its dots show, and `dots` gives them their colour.
  if (bare(ser)) return
  if (!ln) { ln = draw(props, 'ln', { w: 28575, cap: 'rnd' }); put(props, ln, 'shape'); ln.appendChild(draw(props, 'round')) }
  setFill(ln, fill)
}
function paintPoint(ser: Element, at: number, color: string) {
  let p = kids(ser, 'dPt').find(e => val(e, 'idx') === String(at))
  if (!p) {
    p = make(ser, 'dPt', {}, make(ser, 'idx', { val: at }), make(ser, 'bubble3D', { val: 0 }))
    const next = kids(ser, 'dPt').find(e => Number(val(e, 'idx')) > at)
    if (next) ser.insertBefore(p, next)
    else put(ser, p, 'ser')
  }
  setFill(ensure(p, 'spPr', 'point'), color)
}
/** The dots of a line: shown or not when `show` is given, and in its colour. */
function dots(ser: Element, show: boolean | undefined, color?: string) {
  if (!isLine(ser.parentNode as Element)) return
  if (show !== undefined) { cut(down(ser, 'marker')); const m = put(ser, make(ser, 'marker'), 'ser'); m.appendChild(make(m, 'symbol', { val: show ? 'circle' : 'none' })); if (show) m.appendChild(make(m, 'size', { val: 6 })) }
  const m = down(ser, 'marker') ?? (color && bare(ser) ? put(ser, make(ser, 'marker'), 'ser') : undefined)
  if (!m || !color || val(m, 'symbol') === 'none') return
  const props = ensure(m, 'spPr', 'marker')
  setFill(props, color)
  cut(down(props, 'ln'))
}

/** Columns become bars or the other way round, and the rest stays. Bars list their categories from the top, as the sheet does. */
function turn(doc: Document, bars: boolean) {
  for (const g of groupsOf(doc)) set(g, 'barDir', bars ? 'bar' : 'col', 'group')
  const [x, y] = mainAxes(doc)
  if (!x || !y) return
  set(x, 'axPos', bars ? 'l' : 'b', 'axis'); set(y, 'axPos', bars ? 'b' : 'l', 'axis')
  set(ensure(x, 'scaling', 'axis'), 'orientation', bars ? 'maxMin' : 'minMax', 'scaling')
  cut(down(y, 'crossesAt')); set(y, 'crosses', bars ? 'max' : 'autoZero', 'axis')
  for (const [ax, upright] of [[x, bars], [y, !bars]] as const) for (const b of all(down(ax, 'title') ?? make(ax, 'none'), 'bodyPr')) lean(b, upright)
}
const lean = (body: Element, upright: boolean) => { if (upright) { body.setAttribute('rot', '-5400000'); body.setAttribute('vert', 'horz') } else { body.removeAttribute('rot'); body.removeAttribute('vert') } }

function stack(doc: Document, how: boolean | 'percent') {
  const every = groupsOf(doc)
  const bars = every.filter(g => g.localName === 'barChart')
  const list = bars.length ? bars : every.filter(g => /^(line|area)Chart$/.test(g.localName!))
  if (!list.length) { if (how) throw new Error('Only columns, bars, lines and areas can be stacked.'); return }
  for (const g of list) {
    set(g, 'grouping', how === 'percent' ? 'percentStacked' : how ? 'stacked' : g.localName === 'barChart' ? 'clustered' : 'standard', 'group')
    if (g.localName !== 'barChart') continue
    if (how) set(g, 'overlap', 100, 'group')
    else if (val(g, 'overlap') === '100') cut(down(g, 'overlap'))
    // Excel does not open stacked bars with labels past their end.
    if (how) for (const e of all(g, 'dLblPos')) if (e.getAttribute('val') === 'outEnd') cut(e)
  }
  const y = mainAxes(doc)[1]
  const code = down(y, 'numFmt')
  if (y && (how === 'percent' || code?.getAttribute('formatCode') === '0%')) { cut(code); put(y, make(y, 'numFmt', { formatCode: how === 'percent' ? '0%' : 'General', sourceLinked: 1 }), 'axis') }
}

function label(doc: Document, what: boolean | 'percent') {
  const groups = groupsOf(doc)
  if (what === 'percent' && !groups.every(isRound)) throw new Error('Only a pie has labels in percent.')
  for (const g of groups) {
    cut(down(g, 'dLbls'))
    for (const s of kids(g, 'ser')) {
      cut(down(s, 'dLbls'))
      if (!what) continue
      const d = put(s, make(s, 'dLbls'), 'ser')
      for (const [name, on] of [['showLegendKey', false], ['showVal', what === true], ['showCatName', false], ['showSerName', false], ['showPercent', what === 'percent'], ['showBubbleSize', false]] as const) d.appendChild(make(d, name, { val: on ? 1 : 0 }))
    }
  }
}

function setTitle(parent: Element, text: string | null, order: 'chart' | 'axis') {
  let title = down(parent, 'title')
  if (!text) return cut(title)
  text = clean(text)
  const run = down(title, 'tx', 'rich', 'p', 'r', 't')
  if (title && run) {
    // The first run keeps its looks and takes the whole text.
    const r = run.parentNode as Element, p = r.parentNode as Element
    for (const e of [...kids(p).filter(e => e !== r && /^(r|br|fld)$/.test(e.localName!)), ...kids(p.parentNode as Element, 'p').filter(e => e !== p)]) cut(e)
    run.textContent = text
    return
  }
  title ??= put(parent, make(parent, 'title', {}, make(parent, 'overlay', { val: 0 })), order)
  cut(down(title, 'tx'))
  const tx = put(title, make(title, 'tx'), 'title')
  writeTitleText(tx, text)
  if (order === 'axis') lean(down(tx, 'rich', 'bodyPr')!, /^[lr]$/.test(val(parent, 'axPos') ?? ''))
}

/** Makes the plot again as another type, with the same series. Answers with what the new type has no place for. */
function rebuild(doc: Document, kind: Kind, count: number): string[] {
  const plot = all(doc, 'plotArea')[0], chart = plot.parentNode as Element
  const groups = groupsOf(doc)
  if (kind === 'pie' && count > 1) throw new Error('A pie shows one series. Give series with only one.')
  const has = (...names: string[]) => all(plot, ...names).length > 0
  const lost = new Set<string>()
  const drop = (label: string, when: boolean) => { if (when) lost.add(label) }
  drop('the mix of types', new Set(groups.map(g => g.localName)).size > 1)
  drop('the second axis', new Set(groups.map(g => val(g, 'axId'))).size > 1)
  drop('the 3D look', groups.some(g => /3DChart$/.test(g.localName!)))
  const stacked = [...new Set(groups.map(g => val(g, 'grouping')))].find(x => x === 'stacked' || x === 'percentStacked')
  drop('stacking', !!stacked && kind === 'pie')
  drop('the logarithmic scale', has('logBase'))
  drop('trend lines', has('trendline'))
  drop('error bars', has('errBars'))
  drop('guide lines', has('dropLines', 'hiLowLines', 'upDownBars', 'serLines'))
  drop('smooth lines', groups.some(g => kids(g, 'ser').some(s => /^(1|true)$/.test(val(s, 'smooth') ?? '0'))))
  drop('the data table', has('dTable'))
  drop('bubble sizes', has('bubbleSize'))
  drop('labels written by hand', has('dLbl'))
  drop('hidden series', groups.some(g => all(g, 'ser').some(s => above(s, 'ext'))))
  const [oldX, oldY] = mainAxes(doc)
  if (kind === 'pie') { drop('axis titles', [oldX, oldY].some(a => down(a, 'title'))); drop('axis limits', [oldX, oldY].some(a => down(a, 'scaling', 'min') || down(a, 'scaling', 'max'))) }

  const old = groups.flatMap(g => kids(g, 'ser').map(ser => {
    const points = kids(ser, 'dPt')
    const props = down(ser, 'spPr')
    const flat = [fillOf(props), fillOf(down(props, 'ln')), fillOf(down(ser, 'marker', 'spPr'))]
    const color = (isLine(g) ? flat.slice(1) : flat).find(e => e?.localName === 'solidFill')
    drop('gradients and pictures', flat.some(e => /^(gradFill|pattFill|blipFill)$/.test(e?.localName ?? '')))
    drop('colours of single points', points.some(p => used(p) === undefined))
    return { ser, color: color ?? (points.length && points.every(used) ? CHART_LIGHT[0] : undefined), labels: down(ser, 'dLbls') ?? down(g, 'dLbls') }
  }))
  for (const e of [...groups, ...axesOf(doc), ...kids(plot, 'dTable'), ...kids(chart).filter(e => /^(view3D|floor|sideWall|backWall)$/.test(e.localName!))]) cut(e)
  for (const e of kids(all(parseXml(wrap(parts(kind))), 'plotArea')[0])) if (e.localName !== 'layout') put(plot, doc.importNode(e, true) as Element, 'plot')

  const group = groupsOf(doc)[0]
  old.forEach(({ ser: from, color, labels }, i) => {
    const ser = put(group, make(group, 'ser'), 'group')
    put(ser, make(ser, 'idx', { val: val(from, 'idx') ?? i }), 'ser'); put(ser, make(ser, 'order', { val: i }), 'ser')
    // The same elements move over, so that each range goes on belonging to its place.
    for (const [was, name] of [['tx', 'tx'], ['cat', 'cat'], ['xVal', 'cat'], ['val', 'val'], ['yVal', 'val']]) {
      const e = down(from, was)
      if (!e) continue
      const next = put(ser, make(ser, name), 'ser')
      for (const x of kids(e)) next.appendChild(x)
    }
    if (color && kind !== 'pie') paint(ser, color)
    if (kind === 'lines') put(ser, make(ser, 'smooth', { val: 0 }), 'ser')
    if (kind === 'lines') dots(ser, true, typeof color === 'string' ? color : used(ser))
    if (!labels) return
    const d = labels.cloneNode(true) as Element
    // Each type takes only some places for its labels, and a wrong one makes Excel repair the file.
    for (const e of kids(d)) if (/^(dLbl|dLblPos|showLeaderLines|leaderLines|extLst)$/.test(e.localName!)) cut(e)
    if (kind !== 'pie' && /^(1|true)$/.test(val(d, 'showPercent') ?? '0')) { down(d, 'showPercent')!.setAttribute('val', '0'); down(d, 'showVal')?.setAttribute('val', '1') }
    put(ser, d, 'ser')
  })
  const [x, y] = mainAxes(doc)
  for (const [from, to] of [[oldX, x], [oldY, y]]) if (from && to) {
    for (const name of ['title', 'spPr', 'txPr', ...(to === y ? ['numFmt'] : [])]) { const e = down(from, name); if (e) { cut(down(to, name)); put(to, e, 'axis') } }
    if (to === y) for (const name of ['max', 'min']) { const e = down(from, 'scaling', name); if (e) put(down(to, 'scaling')!, e, 'scaling') }
    for (const b of all(down(to, 'title') ?? make(to, 'none'), 'bodyPr')) lean(b, /^[lr]$/.test(val(to, 'axPos') ?? ''))
  }
  if (stacked && kind !== 'pie') stack(doc, stacked === 'percentStacked' ? 'percent' : true)
  return [...lost]
}
