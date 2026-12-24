import { colName, rectName } from '../shared/a1.ts'
import { display } from '../shared/format.ts'
import type { CellView, Change, Chart, Rect } from '../shared/types.ts'
import { above, all, chartName, directions, down, kids, leavesHiddenOut, parseXml, places, writeRef } from './chart-xml.ts'
import type { Workbook } from './workbook.ts'

const COL = 110, ROW = 28
const short = (text: string) => text.replaceAll('$', '')

/** The type as scripts write it, or as the file calls it when scripts cannot make it. */
export const kindOf = (chart: Chart): string => {
  const doc = parseXml(chart.xml)
  const groups = kids(all(doc, 'plotArea')[0] ?? doc.documentElement!).filter(e => /Chart$/.test(e.localName!))
  if (!groups.length) return all(doc, 'series')[0]?.getAttribute('layoutId') ?? 'chart'
  return [...new Set(groups.map(g => { const name = g.localName!.replace(/Chart$/, ''); return name === 'bar' ? (down(g, 'barDir')?.getAttribute('val') === 'bar' ? 'bars' : 'columns') : name === 'line' ? 'lines' : name }))].join('+')
}

/** The cells under a chart. */
export function covered(wb: Workbook, tab: string, { at }: Chart): Rect {
  const t = wb.tabInfo().find(x => x.name === tab)!
  const end = (from: number, px: number, size: (i: number) => number) => { let i = from; for (let left = px - size(i); left > 0; left -= size(i)) i++; return i }
  return { r1: at.r, c1: at.c, r2: end(at.r, at.dy + at.h, r => t.heights?.[r] ?? ROW), c2: end(at.c, at.dx + at.w, c => t.widths[c] ?? COL) }
}

/** What a chart reads, series by series, as scripts and prompts see it. */
export function parts(chart: Chart): { series: { name?: string; categories?: string; values?: string }[]; ranges: string[] } {
  const doc = parseXml(chart.xml)
  const list = places(doc)
  const of = (ser: ReturnType<typeof all>[number], ...names: string[]) => { const i = list.findIndex(f => above(f, 'ser') === ser && above(f, ...names) && !above(f, 'ext')); return i < 0 ? undefined : short(writeRef(chart.refs[i])) }
  const series = all(doc, 'ser').filter(e => !above(e, 'ext')).map(ser => {
    const name = of(ser, 'tx') ?? down(ser, 'tx', 'v')?.textContent ?? undefined, categories = of(ser, 'cat', 'xVal'), values = of(ser, 'val', 'yVal')
    return { ...(name && { name }), ...(categories && { categories }), ...(values && { values }) }
  })
  return { series, ranges: [...new Set(chart.refs.map(r => short(writeRef(r))))] }
}

/** The charts of a tab, for whoever writes the script. */
export const listCharts = (wb: Workbook, tab: string) => wb.chartsIn(tab).map(c => ({ id: c.id, type: kindOf(c), title: chartName(c), covers: rectName(covered(wb, tab, c)), ...parts(c) }))

/** What a chart shows after the script, and what looks wrong with it. */
export function report(wb: Workbook, tab: string, chart: Chart): string {
  const doc = parseXml(chart.xml)
  const list = places(doc), ways = directions(doc, chart.refs), every = !leavesHiddenOut(doc)
  const area = covered(wb, tab, chart)
  const lines = [`Chart ${chart.id} ${JSON.stringify(chartName(chart))} in ${tab}: ${kindOf(chart)}, covers ${rectName(area)}`]
  const wrong: string[] = []
  const read = (i: number) => wb.chartCells(chart.refs[i], ways[i], every)
  const sample = (cells: CellView[]) => { const text = cells.map(c => display(c) || '(empty)'); return `${text.slice(0, 12).join(', ')}${text.length > 12 ? `, ... ${text.at(-1)} (${text.length} points)` : ''}` }
  for (const [n, ser] of all(doc, 'ser').filter(e => !above(e, 'ext')).entries()) {
    const at = (...names: string[]) => list.findIndex(f => above(f, 'ser') === ser && above(f, ...names) && !above(f, 'ext'))
    const [name, cat, val] = [at('tx'), at('cat', 'xVal'), at('val', 'yVal')]
    const title = name >= 0 ? read(name).flat().map(c => display(c)).join(' ') : down(ser, 'tx', 'v')?.textContent || `series ${n + 1}`
    if (name >= 0 && !title) wrong.push(`Series ${n + 1} has an empty name.`)
    if (cat >= 0) { const levels = read(cat); lines.push(`  ${title}, categories ${short(writeRef(chart.refs[cat]))}: ${levels.map(sample).join(' | ')}`) }
    if (val < 0) continue
    const values = read(val).flat()
    lines.push(`  ${title}, values ${short(writeRef(chart.refs[val]))}: ${sample(values)}`)
    const texts = values.filter(c => typeof c.v === 'string' && !c.e && c.v !== '').length, errors = values.filter(c => c.e).length, blanks = values.filter(c => c.v === null || c.v === '').length
    if (!values.some(c => typeof c.v === 'number' && !c.e)) wrong.push(`"${title}" has no numbers to draw.`)
    else if (texts) wrong.push(`"${title}" has text where numbers go: ${texts}.`)
    if (errors) wrong.push(`"${title}" has formula errors: ${errors}.`)
    if (blanks && blanks < values.length) wrong.push(`"${title}" has empty points: ${blanks}.`)
    if (cat >= 0) { const count = Math.max(0, ...read(cat).map(l => l.length)); if (count !== values.length) wrong.push(`"${title}" has ${values.length} values and ${count} categories.`) }
  }
  const count = all(doc, 'ser').filter(e => !above(e, 'ext')).length
  if (count > 1 && !all(doc, 'legend').length) wrong.push('It has several series and no legend.')
  if (count > 8) wrong.push(`It has ${count} series, too many to tell apart.`)
  if (/^(pie|doughnut)$/.test(kindOf(chart))) {
    const at = list.findIndex(f => above(f, 'val') && !above(f, 'ext')), values = at < 0 ? [] : read(at).flat()
    if (values.length > 8) wrong.push(`It has ${values.length} slices, too many to tell apart.`)
    if (values.some(c => typeof c.v === 'number' && c.v < 0)) wrong.push('It has negative values, which a pie cannot show.')
  }
  {
    const size = wb.tabInfo().find(t => t.name === tab)!
    const inside = { ...area, r2: Math.min(area.r2, size.rows - 1), c2: Math.min(area.c2, size.cols - 1) }
    const filled = inside.r2 < inside.r1 || inside.c2 < inside.c1 ? 0 : wb.view(tab, inside).flat().filter(c => c.v !== null).length
    if (filled) wrong.push(`It covers ${filled} cells that have content.`)
    for (const o of wb.chartsIn(tab)) { if (o === chart) continue; const b = covered(wb, tab, o); if (b.r1 <= area.r2 && area.r1 <= b.r2 && b.c1 <= area.c2 && area.c1 <= b.c2) wrong.push(`It overlaps chart ${o.id}.`) }
  }
  return [...lines, ...wrong.map(w => `  Check: ${w}`)].join('\n')
}

/** Charts whose data now goes on right after their range. */
export function behind(wb: Workbook, changes: Change[]): string[] {
  const out = new Set<string>()
  for (const { name } of wb.tabInfo()) for (const c of wb.chartsIn(name)) c.refs.forEach(ref => {
    for (const x of ref.areas) {
      if (x.r1 === x.r2 && x.c1 === x.c2) continue
      const down = x.r2 > x.r1 || x.c1 === x.c2
      const next = down ? { r1: x.r2 + 1, r2: x.r2 + 1, c1: x.c1, c2: x.c2 } : { r1: x.r1, r2: x.r2, c1: x.c2 + 1, c2: x.c2 + 1 }
      if (!changes.some(y => y.tab === ref.tab && y.r1 <= next.r1 && y.r2 >= next.r2 && y.c1 <= next.c2 && next.c1 <= y.c2)) continue
      const size = wb.tabInfo().find(t => t.name === ref.tab)!
      if (next.r1 >= size.rows || next.c1 >= size.cols || !wb.view(ref.tab, { ...next, c2: Math.min(next.c2, size.cols - 1), r2: Math.min(next.r2, size.rows - 1) }).flat().some(v => v.v !== null)) continue
      out.add(`Chart ${c.id} "${chartName(c)}" in ${name} reads ${short(writeRef({ tab: ref.tab, areas: [x] }))}, and ${down ? `row ${next.r1 + 1}` : `column ${colName(next.c1)}`} right after it was written. If that is more of the same data, extend the range.`)
    }
  })
  return [...out].slice(0, 20)
}
