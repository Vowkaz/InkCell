import { display } from '../../shared/format.ts'
import type { CellView, ChartAxis, ChartSeries, ChartView } from '../../shared/types.ts'

/*
 * Turns a chart into shapes with positions in pixels. It knows nothing of the page, so it can be tested on its own.
 */
export interface Box { x: number; y: number; w: number; h: number }
/** `on` is the colour behind a text that sits on a shape. */
export interface Text { x: number; y: number; text: string; at: 'start' | 'middle' | 'end'; role: 'title' | 'axistitle' | 'tick' | 'label'; turn?: true; on?: string }
export type Mark =
  | ({ kind: 'bar'; color: string } & Box)
  | { kind: 'line'; color: string; d: string }
  | { kind: 'area'; color: string; d: string }
  | { kind: 'slice'; color: string; d: string }
  | { kind: 'dot'; color: string; x: number; y: number }
export interface Line { x1: number; y1: number; x2: number; y2: number; role: 'grid' | 'axis' }
export interface Key { x: number; y: number; color: string; line: boolean; text: string }
/** What there is under the pointer, and where to show it. */
export interface Hit { x: number; y: number; title: string; rows: { color: string; name: string; value: string }[]; guide?: Line }
export interface Drawing { plot: Box; marks: Mark[]; lines: Line[]; texts: Text[]; keys: Key[]; hit: (x: number, y: number) => Hit | null; empty: boolean }

export type Measure = (text: string, bold?: boolean) => number
export interface Scale { min: number; max: number; ticks: number[] }

const round = (n: number) => Number(n.toPrecision(12))
/** Clean steps around the values. `zero` is for shapes whose length is the value: they must start at zero. */
export function scaleOf(values: number[], axis: ChartAxis = {}, zero = true, count = 5): Scale {
  if (axis.min !== undefined && axis.max !== undefined && axis.min >= axis.max) axis = {}
  let lo = Infinity, hi = -Infinity
  for (const v of values) { if (v < lo) lo = v; if (v > hi) hi = v }
  if (lo > hi) [lo, hi] = [0, 1]
  if (lo >= 0 && (zero || (hi - lo) / (hi || 1) > 1 / 6 || hi === lo)) lo = 0
  if (hi <= 0 && (zero || (hi - lo) / (-lo || 1) > 1 / 6 || hi === lo)) hi = 0
  if (axis.min !== undefined) lo = axis.min
  if (axis.max !== undefined) hi = axis.max
  if (lo >= hi) hi = lo + (Math.abs(lo) || 1)
  const raw = (hi - lo) / Math.max(1, count)
  const size = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map(m => m * size).find(s => s >= raw * .999)!
  const min = axis.min ?? round(Math.floor(round(lo / step)) * step)
  const max = axis.max ?? round(Math.ceil(round(hi / step)) * step)
  const ticks: number[] = []
  for (let i = Math.ceil(round(min / step)); round(i * step) <= max && ticks.length < 50; i++) ticks.push(round(i * step) + 0)
  return { min, max, ticks }
}

/** Cuts a text to the room it has. */
export function fit(text: string, room: number, measure: Measure, bold = false): string {
  if (measure(text, bold) <= room) return text
  let [lo, hi] = [0, text.length]
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (measure(`${text.slice(0, mid).trimEnd()}…`, bold) <= room) lo = mid; else hi = mid - 1 }
  return lo ? `${text.slice(0, lo).trimEnd()}…` : ''
}

const LINE = 18, PAD = 10
const one = (n: number) => Math.round(n * 10) / 10

function pathOf(points: [number, number][], smooth = false): string {
  if (!smooth || points.length < 3) return points.map(([x, y], i) => `${i ? 'L' : 'M'}${one(x)} ${one(y)}`).join('')
  let d = `M${one(points[0][0])} ${one(points[0][1])}`
  for (let i = 0; i + 1 < points.length; i++) {
    const [a, b, c, e] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(points.length - 1, i + 2)]]
    d += `C${one(b[0] + (c[0] - a[0]) / 6)} ${one(b[1] + (c[1] - a[1]) / 6)} ${one(c[0] - (e[0] - b[0]) / 6)} ${one(c[1] - (e[1] - b[1]) / 6)} ${one(c[0])} ${one(c[1])}`
  }
  return d
}

export function draw(view: ChartView, w: number, h: number, measure: Measure, locale: string): Drawing {
  const series = view.series ?? [], groups = view.groups ?? [], cats = view.categories ?? []
  const show = (v: number | null, numFmt?: string) => (v === null ? '' : display({ v, ...(numFmt && { s: { numFmt } }) }, locale))
  const name = (c: CellView | undefined) => (c ? display(c, locale) : '')
  const marks: Mark[] = [], lines: Line[] = [], texts: Text[] = [], keys: Key[] = []
  const area: Box = { x: PAD, y: PAD, w: Math.max(0, w - PAD * 2), h: Math.max(0, h - PAD * 2) }
  const flat = groups[0]?.kind === 'pie' || groups[0]?.kind === 'doughnut'
  const percent = (v: number) => v.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 })

  if (view.title) {
    texts.push({ x: w / 2, y: area.y + 14, text: fit(view.title.replace(/\s+/g, ' '), area.w, measure, true), at: 'middle', role: 'title' })
    area.y += 26; area.h -= 26
  }

  // The legend names what has a colour. A series made invisible has none.
  const line = (i: number) => groups.some(g => (g.kind === 'line' || g.kind === 'scatter') && g.series.includes(i))
  const names = flat ? cats.map((c, i) => ({ text: name(c), color: series[0]?.colors?.[i] ?? '', line: false })) : series.map((s, i) => ({ text: s.name, color: s.color, line: line(i) })).filter(s => s.color !== 'none')
  if (view.legend && names.length && area.h > 60) {
    const KEY = 18
    if (view.legend === 'l' || view.legend === 'r') {
      const room = Math.min(area.w * .35, 200)
      const wide = Math.min(room, Math.max(...names.map(n => measure(n.text))) + KEY)
      const rows = Math.min(names.length, Math.floor(area.h / LINE))
      const x = view.legend === 'r' ? area.x + area.w - wide : area.x
      const top = area.y + (area.h - rows * LINE) / 2
      names.slice(0, rows).forEach((n, i) => {
        const more = i === rows - 1 && names.length > rows
        keys.push({ x, y: top + i * LINE + LINE / 2, color: more ? 'none' : n.color, line: n.line, text: more ? `+${names.length - rows + 1}` : fit(n.text, wide - KEY, measure) })
      })
      area.w -= wide + PAD
      if (view.legend === 'l') area.x += wide + PAD
    } else {
      const rows: { text: string; color: string; line: boolean; w: number }[][] = [[]]
      let left = area.w, hidden = 0
      for (const n of names) {
        const text = fit(n.text, Math.min(area.w - KEY, 220), measure), wide = measure(text) + KEY + 14
        if (wide > left && rows.at(-1)!.length) { if (rows.length === 2) { hidden++; continue } rows.push([]); left = area.w }
        if (hidden) { hidden++; continue }
        rows.at(-1)!.push({ ...n, text, w: wide }); left -= wide
      }
      if (hidden) rows.at(-1)!.push({ text: `+${hidden}`, color: 'none', line: false, w: 40 })
      const top = view.legend === 't' ? area.y : area.y + area.h - rows.length * LINE
      rows.forEach((row, r) => {
        let x = area.x + Math.max(0, (area.w - row.reduce((n, k) => n + k.w, -14)) / 2)
        for (const k of row) { keys.push({ x, y: top + r * LINE + LINE / 2, color: k.color, line: k.line, text: k.text }); x += k.w }
      })
      area.h -= rows.length * LINE + 6
      if (view.legend === 't') area.y += rows.length * LINE + 6
    }
  }

  /** Values on the shapes, as long as they do not run into each other. */
  const taken: Box[] = []
  const label = (x: number, y: number, text: string, on?: string, room = Infinity, tall = Infinity) => {
    const wide = measure(text)
    const box = { x: x - wide / 2 - 2, y: y - 8, w: wide + 4, h: 16 }
    if (!text || wide + 4 > room || 16 > tall || taken.some(b => b.x < box.x + box.w && box.x < b.x + b.w && b.y < box.y + box.h && box.y < b.y + b.h)) return
    taken.push(box)
    texts.push({ x, y, text, at: 'middle', role: 'label', ...(on && { on }) })
  }

  if (flat) return turns()
  return axes()

  function turns(): Drawing {
    const cx = area.x + area.w / 2, cy = area.y + area.h / 2, r = Math.max(0, Math.min(area.w, area.h) / 2 - 2)
    const rings = groups[0].series.map(i => series[i])
    const hole = groups[0].kind === 'doughnut' ? r * (groups[0].hole ?? 50) / 100 : 0
    const slices: { ring: Box2; from: number; to: number; i: number; s: ChartSeries; share: number }[] = []
    rings.forEach((s, k) => {
      const ring = { a: hole + (r - hole) * k / rings.length, b: hole + (r - hole) * (k + 1) / rings.length }
      // Like Excel, a slice is as large as its value without the sign.
      const total = s.values.reduce<number>((n, v) => n + Math.abs(v ?? 0), 0)
      let from = 0
      s.values.forEach((v, i) => {
        if (!v || !total) return
        const share = Math.abs(v) / total, to = from + share
        const color = s.colors?.[i] ?? s.color
        if (color !== 'none') marks.push({ kind: 'slice', color, d: slice(cx, cy, ring.a, ring.b, from, to) })
        slices.push({ ring, from, to, i, s, share })
        if (s.labels) {
          const mid = (from + to) / 2 * Math.PI * 2, at = ring.a ? (ring.a + ring.b) / 2 : ring.b * .68
          label(cx + Math.sin(mid) * at, cy - Math.cos(mid) * at, s.labels === 'percent' ? percent(share) : show(v, s.numFmt), color, Math.max(20, share * Math.PI * 2 * at), ring.b - ring.a)
        }
        from = to
      })
    })
    return { plot: area, marks, lines, texts, keys, empty: !slices.length, hit: (x, y) => {
      const d = Math.hypot(x - cx, y - cy)
      const turn = (Math.atan2(x - cx, cy - y) / (Math.PI * 2) + 1) % 1
      const s = slices.find(z => d >= z.ring.a && d <= z.ring.b && turn >= z.from && turn < z.to)
      return s ? { x, y, title: name(cats[s.i]), rows: [{ color: s.s.colors?.[s.i] ?? s.s.color, name: percent(s.share), value: show(s.s.values[s.i], s.s.numFmt) }] } : null
    } }
  }

  function axes(): Drawing {
    const scatter = groups[0]?.kind === 'scatter', across = !!groups[0]?.horizontal
    const n = scatter ? 0 : cats.length
    /** From and to of every value, after stacking. */
    const spans = new Map<number, ([number, number] | null)[]>()
    for (const g of groups) {
      const zeroed = (i: number, k: number) => series[i].values[k] ?? (g.kind === 'area' || view.blanks === 'zero' ? 0 : null)
      if (!g.stack) { for (const i of g.series) spans.set(i, series[i].values.map((_, k) => { const v = zeroed(i, k); return v === null ? null : [0, v] })); continue }
      const up = new Array<number>(n).fill(0), under = new Array<number>(n).fill(0)
      const total = Array.from({ length: n }, (_, k) => g.series.reduce((sum, i) => sum + Math.abs(series[i].values[k] ?? 0), 0) || 1)
      for (const i of g.series) spans.set(i, Array.from({ length: n }, (_, k) => {
        const value = series[i].values[k] ?? null
        if (value === null && g.kind === 'bar') return null
        const v = (value ?? 0) / (g.stack === 'percent' ? total[k] : 1)
        const side = v < 0 && g.kind === 'bar' ? under : up
        const from = side[k]
        side[k] += v
        return [from, side[k]]
      }))
    }
    const scaleFor = (second: boolean) => {
      const mine = groups.filter(g => !!g.second === second)
      if (!mine.length) return null
      const a = (second ? view.y2 : view.y) ?? {}
      const values: number[] = []
      for (const g of mine) for (const i of g.series) for (const s of spans.get(i)!) if (s) { values.push(s[1]); if (g.stack || g.kind !== 'line' && g.kind !== 'scatter') values.push(s[0]) }
      const stacked = mine.every(g => g.stack === 'percent')
      const room = across ? area.w / 80 : area.h / 45
      const scale = scaleOf(values, stacked && a.max === undefined ? { ...a, max: Math.max(...values, 0) > 0 ? 1 : 0 } : a, mine.some(g => g.kind === 'bar' || g.kind === 'area'), Math.max(2, Math.min(8, Math.floor(room))))
      return { scale, axis: a, text: (v: number) => (stacked && !a.numFmt?.includes('%') ? percent(v) : show(v, a.numFmt)) }
    }
    const first = scaleFor(false), right = scaleFor(true)
    const xs = scatter ? scaleOf(series.flatMap(s => (s.x ?? []).filter(v => v !== null)), view.x, false, Math.max(2, Math.min(8, Math.floor(area.w / 90)))) : null
    const plot = { ...area }
    const wide = (list: string[]) => Math.max(0, ...list.map(t => measure(t)))

    // Room for the names of the axes, then for their marks.
    const [bottom, side] = across ? [view.y, view.x] : [view.x, view.y]
    if (bottom?.title && !bottom.hidden) { texts.push({ x: 0, y: plot.y + plot.h - 6, text: bottom.title, at: 'middle', role: 'axistitle' }); plot.h -= LINE }
    if (side?.title && !side.hidden) { texts.push({ x: plot.x + 7, y: 0, text: side.title, at: 'middle', role: 'axistitle', turn: true }); plot.x += LINE; plot.w -= LINE }
    if (view.y2?.title && !view.y2.hidden) { texts.push({ x: plot.x + plot.w - 5, y: 0, text: view.y2.title, at: 'middle', role: 'axistitle', turn: true }); plot.w -= LINE }
    const labels = cats.map(name)
    const left = across ? (view.x?.hidden ? 0 : Math.min(area.w * .35, wide(labels.slice(0, 500)))) : first && !view.y?.hidden ? wide(first.scale.ticks.map(first.text)) : 0
    plot.x += left + (left ? 8 : 0); plot.w -= left + (left ? 8 : 0)
    if (right && !view.y2?.hidden) plot.w -= wide(right.scale.ticks.map(right.text)) + 8
    if (!bottom?.hidden) plot.h -= LINE + 2
    plot.y += 4; plot.h -= 4
    if (!left) { plot.x += 2; plot.w -= 2 }
    plot.w = Math.max(1, plot.w); plot.h = Math.max(1, plot.h)
    for (const t of texts) if (t.role === 'axistitle') { if (t.turn) { t.y = plot.y + plot.h / 2; t.text = fit(t.text, plot.h, measure) } else { t.x = plot.x + plot.w / 2; t.text = fit(t.text, plot.w, measure) } }

    const on = (s: Scale, v: number) => (v - s.min) / (s.max - s.min)
    const size = across ? plot.w : plot.h
    /** The pixel of a value along the axis of values. */
    const value = (s: Scale, v: number) => (across ? plot.x + on(s, v) * size : plot.y + size - on(s, v) * size)
    // Only areas go from edge to edge. The others stand in the middle of their place.
    const edges = !scatter && groups.every(g => g.kind === 'area') && n > 1
    const band = (across ? plot.h : plot.w) / Math.max(1, n)
    // Horizontal bars go from the bottom to the top, as in Excel.
    const turned = across ? !view.x?.reversed : !!view.x?.reversed
    const middle = (k: number) => { const i = turned ? n - 1 - k : k; return (across ? plot.y : plot.x) + (edges ? i * plot.w / (n - 1) : (i + .5) * band) }

    for (const a of [first, right]) if (a) {
      for (const v of a.scale.ticks) {
        const p = value(a.scale, v)
        if (a.axis.grid) lines.push(across ? { x1: p, x2: p, y1: plot.y, y2: plot.y + plot.h, role: 'grid' } : { x1: plot.x, x2: plot.x + plot.w, y1: p, y2: p, role: 'grid' })
        if (a.axis.hidden) continue
        if (across) texts.push({ x: p, y: plot.y + plot.h + 12, text: a.text(v), at: 'middle', role: 'tick' })
        else texts.push({ x: a === first ? plot.x - 8 : plot.x + plot.w + 8, y: p, text: a.text(v), at: a === first ? 'end' : 'start', role: 'tick' })
      }
    }
    const zero = first ? value(first.scale, Math.min(Math.max(0, first.scale.min), first.scale.max)) : plot.y + plot.h
    lines.push(across ? { x1: zero, x2: zero, y1: plot.y, y2: plot.y + plot.h, role: 'axis' } : { x1: plot.x, x2: plot.x + plot.w, y1: zero, y2: zero, role: 'axis' })
    if (xs) {
      for (const v of xs.ticks) {
        const x = plot.x + on(xs, v) * plot.w
        if (view.x?.grid) lines.push({ x1: x, x2: x, y1: plot.y, y2: plot.y + plot.h, role: 'grid' })
        if (!view.x?.hidden) texts.push({ x, y: plot.y + plot.h + 12, text: show(v, view.x?.numFmt), at: 'middle', role: 'tick' })
      }
    } else if (!view.x?.hidden && n) {
      // Names that would touch are skipped evenly, and the rest stay whole.
      const longest = across ? LINE : Math.min(wide(labels.slice(0, 500)), 140) + 10
      const room = across ? band : edges ? plot.w / (n - 1) : band
      const every = Math.max(1, Math.ceil(longest / room))
      for (let k = 0; k < n; k += every) {
        const p = middle(k)
        if (across) texts.push({ x: plot.x - 8, y: p, text: fit(labels[k], left, measure), at: 'end', role: 'tick' })
        else texts.push({ x: p, y: plot.y + plot.h + 12, text: fit(labels[k], Math.max(room * every - 6, 20), measure), at: 'middle', role: 'tick' })
      }
    }

    // Areas go behind bars, and lines in front.
    const depth = { area: 0, bar: 1, line: 2, scatter: 2, pie: 0, doughnut: 0 }
    let any = false
    for (const g of [...groups].sort((a, b) => depth[a.kind] - depth[b.kind])) {
      const { scale } = (g.second ? right : first)!
      const count = g.stack ? 1 : g.series.length
      const over = Math.min(100, Math.max(-100, g.overlap ?? 0)) / 100
      const thick = band / Math.max(.1, count - (count - 1) * (g.stack ? 0 : over) + Math.max(0, g.gap ?? 150) / 100)
      const full = thick * (count - (count - 1) * (g.stack ? 0 : over))
      // The last of overlapping areas is in front, and in a stack the first one is at the bottom.
      g.series.forEach((i, place) => {
        const s = series[i], list = spans.get(i)!
        const text = (k: number) => (s.labels === 'percent' ? '' : show(s.values[k] ?? null, s.numFmt))
        if (g.kind === 'bar') {
          list.forEach((span, k) => {
            if (!span) return
            any = true
            const from = value(scale, span[0]), to = value(scale, span[1])
            const slot = turned ? count - 1 - place : place
            const start = middle(k) - full / 2 + (g.stack ? 0 : slot * thick * (1 - over))
            const [a, b] = [Math.min(from, to), Math.abs(to - from)]
            // Bars that touch keep a thin gap, unless they are too thin to spare it.
            const trim = thick > 6 && !(over > 0) ? 1 : 0, cut = g.stack && b > 3 ? 1 : 0
            const box = across ? { x: a, y: start, w: Math.max(0, b - cut), h: Math.max(.5, thick - trim) } : { x: start, y: a + cut, w: Math.max(.5, thick - trim), h: Math.max(0, b - cut) }
            const color = s.colors?.[k] ?? s.color
            if (color !== 'none') marks.push({ kind: 'bar', color, ...box })
            if (!s.labels || color === 'none') return
            const [x, y] = [box.x + box.w / 2, box.y + box.h / 2]
            if (g.stack) label(x, y, text(k), color, box.w, box.h)
            else if (across) label(to + (span[1] < 0 ? -1 : 1) * (measure(text(k)) / 2 + 6), y, text(k))
            else label(x, to + (span[1] < 0 ? 10 : -10), text(k))
          })
          return
        }
        const points = list.map((span, k): [number, number, number] | null => {
          if (!span) return null
          const x = s.x?.[k]
          if (xs && (x === null || x === undefined)) return null
          return [xs ? plot.x + on(xs, x!) * plot.w : middle(k), value(scale, span[1]), k]
        })
        const runs: [number, number, number][][] = [[]]
        for (const p of points) { if (p) runs.at(-1)!.push(p); else if (view.blanks !== 'span' && runs.at(-1)!.length) runs.push([]) }
        for (const run of runs) {
          if (!run.length) continue
          any = true
          const top = run.map(([x, y]): [number, number] => [x, y])
          if (g.kind === 'area') {
            if (s.color === 'none') continue
            const base = run.map(([x, , k]): [number, number] => [x, value(scale, Math.min(Math.max(list[k]![0], scale.min), scale.max))]).reverse()
            marks.push({ kind: 'area', color: s.color, d: `${pathOf(top)}${pathOf(base).replace('M', 'L')}Z` })
          } else if (!s.noLine) marks.push({ kind: 'line', color: s.color, d: pathOf(top, s.smooth) })
          // A lone point has no line to show it.
          if (g.kind !== 'area' && (s.markers || s.noLine || run.length === 1) && s.color !== 'none') for (const [x, y, k] of run) marks.push({ kind: 'dot', color: s.colors?.[k] ?? s.color, x, y })
          if (s.labels) for (const [x, y, k] of run) label(x, y - 12, text(k))
        }
      })
    }

    const within = (x: number, y: number) => x >= plot.x - 4 && x <= plot.x + plot.w + 4 && y >= plot.y - 4 && y <= plot.y + plot.h + 4
    const hit = (x: number, y: number): Hit | null => {
      if (!within(x, y)) return null
      if (xs && first) {
        let best: { d: number; s: ChartSeries; k: number; x: number; y: number } | null = null
        for (const s of series) s.values.forEach((v, k) => {
          const u = s.x?.[k]
          if (v === null || u === null || u === undefined) return
          const p = plot.x + on(xs, u) * plot.w, q = value(first.scale, v), d = Math.hypot(p - x, q - y)
          if (d < 24 && (!best || d < best.d)) best = { d, s, k, x: p, y: q }
        })
        const found = best as { s: ChartSeries; k: number; x: number; y: number } | null
        return found && { x: found.x, y: found.y, title: found.s.name, rows: [{ color: found.s.color, name: show(found.s.x![found.k], view.x?.numFmt), value: show(found.s.values[found.k], found.s.numFmt) }] }
      }
      if (!n) return null
      const along = across ? y - plot.y : x - plot.x
      const i = Math.min(n - 1, Math.max(0, edges ? Math.round(along / (plot.w / (n - 1))) : Math.floor(along / band)))
      const k = turned ? n - 1 - i : i, p = middle(k)
      const rows = series.flatMap(s => (s.color === 'none' || s.values[k] == null ? [] : [{ color: s.colors?.[k] ?? s.color, name: s.name, value: show(s.values[k], s.numFmt) }]))
      if (!rows.length) return null
      return { x: across ? x : p, y: across ? p : y, title: labels[k], rows, ...(!across && groups.every(g => g.kind !== 'bar') && { guide: { x1: p, x2: p, y1: plot.y, y2: plot.y + plot.h, role: 'axis' as const } }) }
    }
    return { plot, marks, lines, texts, keys, hit, empty: !any }
  }
}

type Box2 = { a: number; b: number }
/** A slice between two radii. `from` and `to` go from 0 to 1, clockwise from the top. */
function slice(cx: number, cy: number, a: number, b: number, from: number, to: number): string {
  const at = (r: number, t: number) => `${one(cx + Math.sin(t * Math.PI * 2) * r)} ${one(cy - Math.cos(t * Math.PI * 2) * r)}`
  // An arc cannot end where it starts, so a full turn is made of two halves.
  if (to - from > .9999) {
    const turn = (r: number, way: number) => `M${at(r, 0)}A${one(r)} ${one(r)} 0 0 ${way} ${at(r, .5)}A${one(r)} ${one(r)} 0 0 ${way} ${at(r, 0)}Z`
    return turn(b, 1) + (a ? turn(a, 0) : '')
  }
  const far = to - from > .5 ? 1 : 0
  return `M${at(b, from)}A${one(b)} ${one(b)} 0 ${far} 1 ${at(b, to)}${a ? `L${at(a, to)}A${one(a)} ${one(a)} 0 ${far} 0 ${at(a, from)}` : `L${one(cx)} ${one(cy)}`}Z`
}
