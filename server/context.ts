import { colName, rectName } from '../shared/a1.ts'
import { display, isDateFmt } from '../shared/format.ts'
import type { CellView, Raw, Rect, TabInfo } from '../shared/types.ts'
import { listCharts } from './chart-report.ts'
import type { Workbook } from './workbook.ts'

/** Tabs up to this many characters are shown whole; larger ones as a sample and a profile of each column. */
const WHOLE = 24_000
const MAX_COLS_SHOWN = 60

/** A cell as scripts and prompts see it: dates as text, everything else as it is. */
export const asData = (c: CellView): Raw => (typeof c.v === 'number' && isDateFmt(c.s?.numFmt) ? display({ v: c.v, s: { numFmt: Number.isInteger(c.v) ? 'yyyy-mm-dd' : 'yyyy-mm-dd hh:mm' } }) : c.v)

function cellText(c: CellView): string {
  const v = asData(c)
  const s = `${c.f ? `${c.f} -> ` : ''}${v ?? ''}`
  return JSON.stringify(s.length > 300 ? `${s.slice(0, 300)}...` : s).slice(1, -1)
}

/** Rows as tab-separated text with row numbers and column letters. Only the first and last ones if there are many. */
export function table(wb: Workbook, tab: string, x: Rect, head = Infinity, tail = 0): string {
  const row = (r: number) => [r + 1, ...wb.view(tab, { ...x, r1: r, r2: r })[0].map(cellText)].join('\t')
  const out = [['', ...Array.from({ length: x.c2 - x.c1 + 1 }, (_, i) => colName(x.c1 + i))].join('\t')]
  const count = x.r2 - x.r1 + 1
  const cut = count > head + tail
  for (let i = 0; i < count; i++) {
    if (cut && i === head) { out.push(`(${count - head - tail} rows not shown)`); i = count - tail }
    if (i < count) out.push(row(x.r1 + i))
  }
  return out.join('\n')
}

function profile(wb: Workbook, tab: string, rows: number, c: number): string {
  const cells = wb.view(tab, { r1: 1, r2: rows - 1, c1: c, c2: c }).map(r => r[0])
  const filled = cells.filter(x => x.v !== null)
  const kinds = new Map<string, number>()
  const distinct = new Set<string>()
  let [min, max] = [Infinity, -Infinity]
  for (const x of filled) {
    const kind = x.e ? 'error' : typeof x.v === 'number' ? (isDateFmt(x.s?.numFmt) ? 'date' : 'number') : typeof x.v === 'boolean' ? 'true/false' : 'text'
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1)
    if (typeof x.v === 'number') { min = Math.min(min, x.v); max = Math.max(max, x.v) }
    if (distinct.size <= 25) distinct.add(String(asData(x)).slice(0, 60))
  }
  const parts = [[...kinds].map(([k, n]) => `${n} ${k}`).join(', ') || 'empty']
  if (cells.length > filled.length && filled.length) parts.push(`${cells.length - filled.length} empty`)
  if (kinds.has('number')) parts.push(`${min} to ${max}`)
  if (distinct.size <= 25 && filled.length) parts.push(`only these values: ${[...distinct].map(v => JSON.stringify(v)).join(', ')}`)
  const fmt = filled[0]?.s?.numFmt
  if (fmt) parts.push(`format ${fmt}`)
  return `${colName(c)}: ${parts.join('; ')}`
}

/** Where the tables of a tab are, and which columns hide rows from the person now. */
function about({ tables }: TabInfo): string {
  if (!tables) return ''
  const each = tables.map(x => { const by = Object.keys(x.filters).map(c => colName(Number(c))); return `${rectName(x)}${by.length ? ` filtered by ${by.join(' ')}` : ''}` })
  return ` tables="${each.join('; ')}"`
}

/** The charts of a tab, so that nothing is written under them. */
function charts(wb: Workbook, tab: string): string {
  const list = listCharts(wb, tab)
  if (!list.length) return ''
  const lines = list.slice(0, 30).map(c => `chart ${c.id} ${JSON.stringify(c.title)}: ${c.type}, covers ${c.covers}, reads ${c.ranges.slice(0, 12).join(' ')}${c.ranges.length > 12 ? ` and ${c.ranges.length - 12} more` : ''}`)
  return `<charts>\n${lines.join('\n')}${list.length > 30 ? `\n(${list.length - 30} more, see s.charts())` : ''}\n</charts>\n`
}

/** What Claude is told about the workbook before it writes a script. */
export function describe(wb: Workbook, selection?: { tab: string; range: Rect }): string {
  let room = WHOLE * 2
  const out = wb.tabInfo().map(t => {
    const head = `<tab name=${JSON.stringify(t.name)} rows="${t.rows}" columns="${t.cols}"${about(t)}>`
    const drawn = charts(wb, t.name)
    room -= drawn.length
    if (!t.rows || !t.cols) return `${head}empty${drawn && `\n${drawn}`}</tab>`
    const all = { r1: 0, c1: 0, r2: t.rows - 1, c2: Math.min(t.cols, MAX_COLS_SHOWN) - 1 }
    if (room < 2000) return `${head}not shown</tab>`
    if (t.rows * (all.c2 + 1) <= 6000) {
      const whole = table(wb, t.name, all)
      if (whole.length <= Math.min(WHOLE, room)) { room -= whole.length; return `${head}\n${whole}\n${drawn}</tab>` }
    }
    const sample = table(wb, t.name, all, 15, 3).slice(0, WHOLE)
    room -= sample.length
    const columns = Array.from({ length: all.c2 + 1 }, (_, c) => profile(wb, t.name, t.rows, c)).join('\n')
    return `${head}\n${sample}\n<columns below row 1>\n${columns}\n</columns>\n${drawn}</tab>`
  })
  if (selection) {
    const t = wb.tabInfo().find(x => x.name === selection.tab)
    if (t) out.push(`<selection>${selection.tab}!${rectName(selection.range)}</selection>`)
  }
  return `<workbook>\n${out.join('\n')}\n</workbook>`
}
