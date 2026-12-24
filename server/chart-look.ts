import type { Element } from '@xmldom/xmldom'
import { display, isDateFmt } from '../shared/format.ts'
import type { CellView, Chart, ChartAxis, ChartGroup, ChartRef, ChartSeries, ChartView } from '../shared/types.ts'
import { above, all, chartName, directions, down, kids, parseXml, places, type ReadCells, leavesHiddenOut, writeRef } from './chart-xml.ts'

/** Points of each series that go to the screen. */
export const MAX_POINTS = 2000
const MAX_SLICES = 200

const DRAWN: Record<string, ChartGroup['kind']> = { barChart: 'bar', lineChart: 'line', areaChart: 'area', pieChart: 'pie', doughnutChart: 'doughnut', scatterChart: 'scatter' }
/** The colours Office gives a file without a theme. */
const OFFICE: Record<string, string> = { dk1: '000000', lt1: 'FFFFFF', dk2: '44546A', lt2: 'E7E6E6', accent1: '4472C4', accent2: 'ED7D31', accent3: 'A5A5A5', accent4: 'FFC000', accent5: '5B9BD5', accent6: '70AD47' }
const NAMES: Record<string, string> = { tx1: 'dk1', bg1: 'lt1', tx2: 'dk2', bg2: 'lt2' }
const PRESETS: Record<string, string> = { black: '000000', white: 'FFFFFF', red: 'FF0000', green: '008000', blue: '0000FF', yellow: 'FFFF00', orange: 'FFA500', gray: '808080', grey: '808080', purple: '800080' }

const val = (e: Element | undefined, ...path: string[]) => down(e, ...path)?.getAttribute('val') ?? undefined
const on = (e: Element | undefined) => !!e && !/^(0|false)$/.test(e.getAttribute('val') ?? '1')
const num = (s: string | undefined) => (s !== undefined && s.trim() !== '' && Number.isFinite(Number(s)) ? Number(s) : undefined)

export function readPalette(theme?: string): Record<string, string> {
  const out = { ...OFFICE }
  if (!theme) return out
  try {
    for (const e of kids(all(parseXml(theme), 'clrScheme')[0])) {
      const c = kids(e)[0]
      const hex = c?.getAttribute('lastClr') || c?.getAttribute('val')
      if (hex && /^[0-9a-f]{6}$/i.test(hex)) out[e.localName!] = hex
    }
  } catch { /* the usual colours do */ }
  return out
}

/** A colour of the file as #rrggbb, with the changes in light that Office applies to it. */
function readColor(fill: Element | undefined, palette: Record<string, string>): string | undefined {
  const c = fill && kids(fill)[0]
  if (!c) return
  const v = c.getAttribute('val') ?? ''
  const hex = c.localName === 'srgbClr' ? v : c.localName === 'schemeClr' ? palette[NAMES[v] ?? v] : c.localName === 'sysClr' ? c.getAttribute('lastClr') : PRESETS[v]
  if (!hex || !/^[0-9a-f]{6}$/i.test(hex)) return
  let rgb = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
  for (const m of kids(c)) {
    const by = Number(m.getAttribute('val')) / 100_000
    if (!Number.isFinite(by)) continue
    // Mixing with white or black stays close to what Office does with the light of a colour.
    if (m.localName === 'lumMod' || m.localName === 'shade') rgb = rgb.map(x => x * by)
    else if (m.localName === 'lumOff') rgb = rgb.map(x => x + by)
    else if (m.localName === 'tint') rgb = rgb.map(x => 1 - (1 - x) * by)
  }
  return `#${rgb.map(x => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, '0')).join('')}`
}

/** The colour of a shape: `none` when it was made invisible, undefined when the program chooses. */
function fillOf(props: Element | undefined, palette: Record<string, string>): string | undefined {
  if (!props) return
  if (down(props, 'noFill')) return 'none'
  return readColor(down(props, 'solidFill'), palette) ?? readColor(all(props, 'gs')[0], palette) ?? readColor(down(props, 'pattFill', 'fgClr'), palette)
}

const auto = (i: number, palette: Record<string, string>) => {
  const hex = palette[`accent${(i % 6) + 1}`]
  const turn = Math.floor(i / 6)
  if (!turn) return `#${hex.toLowerCase()}`
  const by = turn % 2 ? .6 : 1.3
  return `#${[0, 2, 4].map(k => Math.round(Math.min(255, parseInt(hex.slice(k, k + 2), 16) * by)).toString(16).padStart(2, '0')).join('')}`
}

/** What the screen needs to draw a chart, with its values as they are now. */
export function readLook(chart: Chart, read: ReadCells, palette: Record<string, string>): ChartView {
  const doc = parseXml(chart.xml)
  const every = !leavesHiddenOut(doc)
  const list = places(doc)
  const ways = directions(doc, chart.refs)
  const base = { id: chart.id, at: chart.at, name: chartName(chart), ranges: [...new Set(chart.refs.map(writeRef))] }
  const plot = all(doc, 'plotArea')[0]
  const groups = plot ? kids(plot).filter(e => /Chart$/.test(e.localName!)) : []
  const type = groups.length ? [...new Set(groups.map(g => g.localName!.replace(/Chart$/, '')))].join('+') : all(doc, 'series')[0]?.getAttribute('layoutId') ?? 'chart'
  const not = (): ChartView => ({ ...base, type, drawn: false })

  const kinds = groups.map(g => DRAWN[g.localName!])
  const flat = kinds.some(k => k === 'pie' || k === 'doughnut')
  const horizontal = groups.some(g => val(g, 'barDir') === 'bar')
  const mixed = new Set(kinds).size > 1
  if (!groups.length || kinds.some(k => !k) || (flat && groups.length > 1) || (mixed && (horizontal || kinds.some(k => k !== 'bar' && k !== 'line')))) return not()
  if (kinds.filter(k => k === 'bar').length > 1 || (horizontal && groups.length > 1)) return not()
  const axes = kids(plot).filter(e => /Ax$/.test(e.localName!))
  if (axes.some(a => down(a, 'scaling', 'logBase'))) return not()

  let simplified = all(doc, 'trendline', 'errBars', 'gradFill', 'pattFill', 'blipFill', 'dLbl', 'userShapes', 'dropLines', 'hiLowLines', 'upDownBars', 'dTable').length > 0
    || all(doc, 'effectLst').some(e => kids(e).length > 0) || all(doc, 'showSerName').some(e => on(e) && above(e, 'dLbls')) || (!flat && all(doc, 'showCatName').some(on))

  /** Points of a part of a series: from the cells it reads, or the values kept in the chart. */
  const cells = (e: Element | undefined): CellView[] => {
    if (!e) return []
    const i = list.findIndex(f => above(f, e.localName!) === e && !above(f, 'ext'))
    if (i >= 0) {
      const levels = read(chart.refs[i] as ChartRef, ways[i], every)
      if (levels.length < 2) return levels[0] ?? []
      // Outer levels are written only where they change.
      const last: string[] = []
      return Array.from({ length: Math.max(...levels.map(l => l.length)) }, (_, p) => ({ v: levels.map((l, k) => { const s = l[p] ? display(l[p]) : ''; if (s) last[k] = s; return s || last[k] || '' }).filter(Boolean).join(' ') }))
    }
    const lit = down(e, 'numLit') ?? down(e, 'strLit')
    if (!lit) return []
    const out: CellView[] = Array.from({ length: Math.min(100_000, num(val(lit, 'ptCount')) ?? 0) }, () => ({ v: null }))
    const code = down(lit, 'formatCode')?.textContent
    for (const p of kids(lit, 'pt')) { const at = Number(p.getAttribute('idx')), v = down(p, 'v')?.textContent ?? ''; if (out[at]) out[at] = lit.localName === 'numLit' ? { v: num(v) ?? null, ...(code && code !== 'General' && { s: { numFmt: code } }) } : { v } }
    return out
  }
  const text = (e: Element | undefined) => {
    if (!e) return ''
    const live = cells(e)
    if (live.length) return live.map(c => display(c)).filter(Boolean).join(' ')
    return down(e, 'v')?.textContent ?? all(e, 'p').map(p => all(p, 't').map(t => t.textContent).join('')).join('\n')
  }
  const numbers = (list: CellView[]) => list.map(c => (typeof c.v === 'number' && !c.e ? c.v : null))
  const format = (list: CellView[]) => list.find(c => typeof c.v === 'number')?.s?.numFmt

  const series: ChartSeries[] = []
  const out: ChartGroup[] = []
  let categories: CellView[] = []
  const firstAxis = val(groups[0], 'axId')
  for (const [n, g] of groups.entries()) {
    const kind = kinds[n]
    const grouping = val(g, 'grouping')
    const varied = on(down(g, 'varyColors')) && !!down(g, 'varyColors')
    const members: number[] = []
    const sers = kids(g, 'ser')
    for (const e of sers) {
      const values = cells(down(e, kind === 'scatter' ? 'yVal' : 'val'))
      const own = cells(down(e, kind === 'scatter' ? 'xVal' : 'cat'))
      if (kind !== 'scatter' && own.length > categories.length) categories = own
      const i = num(val(e, 'idx')) ?? series.length
      const props = down(e, 'spPr')
      const line = kind === 'line' || kind === 'scatter'
      const stroke = down(props, 'ln')
      const color = line ? fillOf(stroke, palette) : fillOf(props, palette)
      const marker = val(e, 'marker', 'symbol')
      const markers = line && marker !== 'none' && (!!marker || (kind === 'line' ? on(down(g, 'marker')) && !!down(g, 'marker') : val(g, 'scatterStyle') !== 'smooth' && val(g, 'scatterStyle') !== 'line'))
      const markColor = fillOf(down(e, 'marker', 'spPr'), palette)
      const labels = down(e, 'dLbls') ?? down(g, 'dLbls')
      const shown = labels && !on(down(labels, 'delete') ?? undefined) ? (on(down(labels, 'showVal')) ? 'value' : on(down(labels, 'showPercent')) ? 'percent' : undefined) : undefined
      const split = flat || (varied && sers.length === 1 && kind === 'bar')
      const points: Record<number, string> = {}
      for (const p of kids(e, 'dPt')) { const c = fillOf(down(p, 'spPr'), palette); const at = num(val(p, 'idx')); if (c && at !== undefined) points[at] = c }
      if (flat && sers.indexOf(e) > 0 && kind === 'pie') continue
      const code = format(values)
      members.push(series.push({
        name: text(down(e, 'tx')), color: color === 'none' && line ? (markColor && markColor !== 'none' ? markColor : auto(i, palette)) : (color ?? auto(i, palette)), values: numbers(values),
        ...(kind === 'scatter' && { x: own.length ? numbers(own).map((v, k) => v ?? k + 1) : values.map((_, k) => k + 1) }),
        ...(line && color === 'none' && { noLine: true as const }), ...(markers && { markers: true as const }), ...(line && on(down(e, 'smooth')) && !!down(e, 'smooth') && { smooth: true as const }),
        ...(shown && { labels: shown }), ...(code && { numFmt: code }),
        ...((split || Object.keys(points).length) && { colors: values.map((_, k) => points[k] ?? (split && (flat || !color) ? auto(k, palette) : null)) }),
      }) - 1)
    }
    const second = n > 0 && val(g, 'axId') !== firstAxis
    out.push({ kind, series: members, ...(horizontal && { horizontal: true as const }), ...(second && { second: true as const }),
      ...(grouping === 'stacked' && { stack: 'stacked' as const }), ...(grouping === 'percentStacked' && { stack: 'percent' as const }),
      ...(kind === 'bar' && { gap: num(val(g, 'gapWidth')) ?? 150, overlap: num(val(g, 'overlap')) ?? 0 }), ...(kind === 'doughnut' && { hole: num(val(g, 'holeSize')) ?? 50 }) })
  }
  const length = Math.max(categories.length, ...series.map(s => s.values.length), 0)
  if (flat && length > MAX_SLICES) return not()

  const axisOf = (id: string | undefined) => axes.find(a => val(a, 'axId') === id)
  const axis = (a: Element | undefined, codes: (string | undefined)[]): ChartAxis => {
    const code = down(a, 'numFmt')
    const linked = !code || /^(1|true)$/.test(code.getAttribute('sourceLinked') ?? '0')
    const numFmt = linked ? codes.find(Boolean) : code.getAttribute('formatCode')
    const title = text(down(a, 'title', 'tx'))
    return { ...(title && { title }), ...(numFmt && numFmt !== 'General' && { numFmt }), ...(num(val(a, 'scaling', 'min')) !== undefined && { min: num(val(a, 'scaling', 'min')) }), ...(num(val(a, 'scaling', 'max')) !== undefined && { max: num(val(a, 'scaling', 'max')) }),
      ...(down(a, 'majorGridlines') && { grid: true as const }), ...(a && down(a, 'delete') && on(down(a, 'delete')) && { hidden: true as const }), ...(val(a, 'scaling', 'orientation') === 'maxMin' && { reversed: true as const }) }
  }
  const pair = (g: Element) => { const [x, y] = kids(g, 'axId').map(a => axisOf(a.getAttribute('val') ?? undefined)); return x?.localName === 'valAx' && y && y.localName !== 'valAx' ? [y, x] : [x, y] }
  const codes = (second: boolean) => out.filter(g => !!g.second === second).flatMap(g => g.series.map(i => series[i].numFmt))
  const [x, y] = flat ? [] : pair(groups[0])
  const other = out.findIndex(g => g.second)
  const y2 = other > 0 ? pair(groups[other])[1] : undefined
  // Values from top to bottom are rare, and drawn the usual way they would say the opposite.
  if ([y, y2].some(a => val(a, 'scaling', 'orientation') === 'maxMin') || (kinds[0] === 'scatter' && val(x, 'scaling', 'orientation') === 'maxMin')) return not()
  const catCode = format(categories)
  if (x?.localName === 'dateAx' && isDateFmt(catCode)) {
    const days = numbers(categories).filter(v => v !== null)
    let [least, most] = [Infinity, 1]
    for (let i = 1; i < days.length; i++) { const gap = days[i] - days[i - 1]; least = Math.min(least, gap); most = Math.max(most, gap) }
    if (least <= 0 || most > 1.5 * least) simplified = true
  }
  const code = down(x, 'numFmt')
  if (code && kinds[0] !== 'scatter' && /^(0|false)$/.test(code.getAttribute('sourceLinked') ?? '1')) { const numFmt = code.getAttribute('formatCode')!; if (numFmt !== 'General') categories = categories.map(c => (typeof c.v === 'number' ? { v: c.v, s: { numFmt } } : c)) }

  const top = all(doc, 'chart').find(e => e.parentNode === doc.documentElement)
  const heading = down(top, 'title')
  const title = heading && (text(down(heading, 'tx')) || (series.length === 1 ? series[0].name : ''))
  const legend = down(top, 'legend')
  const blanks = val(top, 'dispBlanksAs')
  const keep = sample(series, length)
  if (keep) for (const s of series) for (const k of ['values', 'x', 'colors'] as const) if (s[k]) (s[k] as unknown[]) = keep.map(i => s[k]![i] ?? null)
  const labels = Array.from({ length }, (_, i): CellView => { const c = categories[i]; return !c || c.v === null ? { v: categories.length ? '' : String(i + 1) } : { v: c.e ? '' : c.v, ...(c.s?.numFmt && { s: { numFmt: c.s.numFmt } }) } })
  return { ...base, type, drawn: true, groups: out, series, categories: kinds[0] === 'scatter' ? [] : keep ? keep.map(i => labels[i]) : labels,
    ...(title && { title }), ...(legend && { legend: ((p => (p === 'tr' ? 'r' : p)) (val(legend, 'legendPos') ?? 'r')) as ChartView['legend'] }),
    ...(!flat && { x: axis(x, kinds[0] === 'scatter' ? [undefined] : []), y: axis(y, codes(false)) }), ...(y2 && { y2: axis(y2, codes(true)) }),
    blanks: blanks === 'gap' || blanks === 'span' ? blanks : blanks === 'zero' ? 'zero' : 'gap', ...(simplified && { simplified: true as const }), ...(keep && { sampled: length }) }
}

/** The points to show when there are too many: the lowest and highest of each stretch, so no peak is lost. */
export function sample(series: Pick<ChartSeries, 'values'>[], length: number): number[] | null {
  if (length <= MAX_POINTS) return null
  // Only the first series count beyond this, or each stretch would have more points than the screen takes.
  const lead = series.slice(0, 50)
  const stretches = Math.max(1, Math.floor(MAX_POINTS / (2 * Math.max(1, lead.length))))
  const keep = new Set<number>()
  for (let s = 0; s < stretches; s++) {
    const [from, to] = [Math.floor(s * length / stretches), Math.floor((s + 1) * length / stretches)]
    if (!lead.length) keep.add(from)
    for (const { values } of lead) {
      let [low, high] = [-1, -1]
      for (let i = from; i < to; i++) { const v = values[i]; if (v == null) continue; if (low < 0 || v < values[low]!) low = i; if (high < 0 || v > values[high]!) high = i }
      if (low >= 0) { keep.add(low); keep.add(high) }
    }
  }
  return [...keep].sort((a, b) => a - b)
}
