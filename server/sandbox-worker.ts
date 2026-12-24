import { parentPort, workerData } from 'node:worker_threads'
import { getQuickJS } from 'quickjs-emscripten'
import { colIndex, colName, rectName } from '../shared/a1.ts'
import type { Change, Raw, Snapshot } from '../shared/types.ts'
import { behind, covered, listCharts, report as chartReport } from './chart-report.ts'
import { readEdit, readNew } from './chart-write.ts'
import { chartName } from './chart-xml.ts'
import { asData, table } from './context.ts'
import type { Job, Outcome } from './sandbox.ts'
import { PRELUDE } from './script-api.ts'
import { filterKey, Workbook } from './workbook.ts'

const SCRIPT_MS = 30_000
const MEMORY = 512 * 1024 * 1024

const job = workerData as Job
const wb = new Workbook(job.snapshot)
wb.trackValues()
const errorsBefore = wb.errors(0).count
const actions = new Map<string, number>()
const logs: string[] = []
let replied: string | null = null
let edits = 0

const did = (label: string, n = 1) => { edits++; actions.set(label, (actions.get(label) ?? 0) + n) }
/** The charts the script changed, by id. Ids are of the whole workbook. */
const drawn = new Map<number, 'Created' | 'Changed'>()
const text = (v: unknown, what: string) => { if (typeof v !== 'string' || !v) throw new Error(`${what} must be text.`); return v }
const whole = (v: unknown, what: string) => { if (!Number.isInteger(v) || (v as number) < 1) throw new Error(`${what} must be a whole number from 1.`); return v as number }
const place = (axis: string, v: unknown) => (axis === 'rows' ? whole(v, 'The row') : /^[A-Za-z]{1,3}$/.test(String(v)) ? colIndex(String(v)) + 1 : whole(v, 'The column')) - 1
const size = (name: string) => {
  const t = wb.tabInfo().find(x => x.name.toLowerCase() === name.toLowerCase())
  if (!t) throw new Error(`There is no tab named "${name}". Tabs: ${wb.tabInfo().map(x => x.name).join(', ')}.`)
  return t
}
const STYLE: Record<string, (v: unknown) => boolean> = {
  bold: v => typeof v === 'boolean', italic: v => typeof v === 'boolean', wrap: v => typeof v === 'boolean',
  color: v => /^#[0-9a-f]{6}$/i.test(String(v)), bg: v => /^#[0-9a-f]{6}$/i.test(String(v)),
  align: v => ['left', 'center', 'right'].includes(String(v)), numFmt: v => typeof v === 'string' && v.length <= 100,
}
function style(v: unknown) {
  if (!v || typeof v !== 'object') throw new Error('format needs an object of properties.')
  for (const [k, x] of Object.entries(v)) if (!STYLE[k] || (x !== null && !STYLE[k](x))) throw new Error(`"${k}: ${JSON.stringify(x)}" is not a valid format.`)
  return v
}
function values(v: unknown): Raw[][] {
  return (v as unknown[][]).map(row => {
    if (!Array.isArray(row)) throw new Error('set needs a 2D array: every row must be an array.')
    return row.map(x => { if (x !== null && typeof x === 'object') throw new Error('Cells take text, numbers, true/false or null.'); return x as Raw })
  })
}

function tablesOf(name: string) {
  return (size(name).tables ?? []).map(({ filters, ...x }) => {
    const hides = (c: number) => {
      const set = new Set(filters[c].values)
      return wb.view(name, { r1: x.r1 + 1, r2: x.r2, c1: c, c2: c }).filter(([v]) => set.has(filterKey(v)) !== filters[c].keep).length
    }
    return { range: rectName(x), filters: Object.fromEntries(Object.keys(filters).map(c => [colName(Number(c)), hides(Number(c))])) }
  })
}

/* eslint-disable @typescript-eslint/no-explicit-any */
const host: Record<string, (...a: any[]) => unknown> = {
  open: name => size(text(name, 'The tab name')).name,
  size: name => { const { rows, cols } = size(name); return { rows, cols } },
  documents: () => job.documents ?? [],
  tabs: () => wb.tabInfo().map(({ name, rows, cols }) => ({ name, rows, cols })),
  get: (t, r) => wb.view(t, wb.range(t, text(r, 'The range'))).map(row => row.map(asData)),
  formulas: (t, r) => wb.view(t, wb.range(t, text(r, 'The range'))).map(row => row.map(c => c.f ?? null)),
  set: (t, start, v) => { wb.setCells(t, text(start, 'The start cell'), values(v)); edits++ },
  fill: (t, a, b, valuesOnly, to) => { wb.fill(t, text(a, 'The source'), text(b, 'The target'), valuesOnly, to); edits++ },
  clear: (t, r, formats) => { wb.clear(t, text(r, 'The range'), formats); edits++ },
  sort: (t, r, by) => { wb.sort(t, text(r, 'The range'), by); did(`Sorted ${r} in ${t}`) },
  tables: t => tablesOf(t),
  table: (t, r) => { did(`Made ${rectName(wb.setTable(t, wb.range(t, text(r, 'The range'))))} a table in ${t}`) },
  untable: (t, r) => { wb.removeTable(t, r === null ? null : wb.range(t, text(r, 'The range'))); did(`Turned the table back into plain cells in ${t}`) },
  filter: (t, column, wanted, cell) => {
    if (!/^[A-Za-z]{1,3}$/.test(String(column))) throw new Error('The column must be letters, such as "B".')
    const c = colIndex(column)
    const at = cell === null ? undefined : wb.range(t, text(cell, 'The cell')).r1
    if (wanted !== null) {
      if (!Array.isArray(wanted) || !wanted.length || wanted.some(v => v !== null && typeof v === 'object')) throw new Error('filter needs an array with at least one value.')
      const { table } = wb.tableAt(t, c, at)
      const cells = wb.view(t, { r1: table.r1 + 1, r2: table.r2, c1: c, c2: c }).map(row => row[0])
      const keys = wanted.map(v => {
        const found = cells.filter(x => (asData(x) ?? '') === (v ?? '') || filterKey(x) === String(v ?? '')).map(filterKey)
        if (!found.length) throw new Error(`Column ${column} of the table has no ${JSON.stringify(v)}.`)
        return found
      })
      wb.setFilter(t, c, { keep: true, values: keys.flat() }, at)
    } else wb.setFilter(t, c, null, at)
    did(`${wanted ? 'Filtered' : 'Removed the filter from'} column ${colName(c)} in ${t}`)
  },
  charts: t => listCharts(wb, size(t).name),
  editChart: (t, id, changes) => {
    const lost = wb.editChart(t, whole(id, 'The chart'), readEdit(changes))
    edits++
    if (!drawn.has(id)) drawn.set(id, 'Changed')
    // A chart made by this script had nothing to lose.
    if (lost.length && drawn.get(id) !== 'Created') did(`The new type of the chart "${chartName(wb.chart(t, id))}" in ${size(t).name} left out ${lost.join(', ')}`)
  },
  chart: (t, options) => { const id = wb.addChart(t, readNew(options)); edits++; drawn.set(id, 'Created'); return id },
  removeChart: (t, id) => {
    const name = chartName(wb.chart(t, whole(id, 'The chart')))
    wb.removeChart(t, id)
    if (drawn.get(id) === 'Created') edits++
    else did(`Deleted the chart "${name}" from ${size(t).name}`)
    drawn.delete(id)
  },
  format: (t, r, s) => { wb.format(t, text(r, 'The range'), style(s) as never); edits++ },
  width: (t, c, px) => { if (typeof px !== 'number') throw new Error('The width must be a number.'); wb.setWidth(t, text(c, 'The columns'), px); did(`Resized columns in ${t}`) },
  height: (t, r, px) => { if (typeof px !== 'number') throw new Error('The height must be a number.'); wb.setHeight(t, text(r, 'The rows'), px); did(`Resized rows in ${t}`) },
  insert: (t, axis, at, n) => { wb.insert(t, axis, place(axis, at), whole(n, 'The count')); did(`Inserted ${axis} in ${t}`, n) },
  remove: (t, axis, at, n) => { wb.remove(t, axis, place(axis, at), whole(n, 'The count')); did(`Deleted ${axis} in ${t}`, n) },
  addTab: name => { wb.addTab(text(name, 'The tab name')); did(`Added tab ${name}`) },
  rename: (t, to) => { wb.renameTab(t, text(to, 'The tab name')); did(`Renamed tab ${t} to ${to}`) },
  drop: t => { wb.deleteTab(t); did(`Deleted tab ${t}`) },
  calc: (f, t) => wb.calculate(t ?? wb.tabInfo()[0].name, text(f, 'The formula')),
  find: (q, t) => wb.search(text(q, 'The text'), t ?? undefined),
  log: s => { if (logs.length < 200) logs.push(String(s).slice(0, 4000)) },
  reply: s => { replied = String(s).slice(0, 4000) },
}

async function execute(script: string): Promise<string | null> {
  const runtime = (await getQuickJS()).newRuntime()
  runtime.setMemoryLimit(MEMORY)
  runtime.setMaxStackSize(1024 * 1024)
  const until = Date.now() + SCRIPT_MS
  runtime.setInterruptHandler(() => Date.now() > until)
  const vm = runtime.newContext()
  vm.newFunction('__host', (name, args) => {
    let out: unknown
    try { out = { value: host[vm.getString(name)](...JSON.parse(vm.getString(args))) ?? null } } catch (e) { out = { error: (e as Error).message } }
    return vm.newString(JSON.stringify(out))
  }).consume(f => vm.setProp(vm.global, '__host', f))
  const run = (code: string, file: string) => {
    const r = vm.evalCode(code, file)
    if (!r.error) { r.value.dispose(); return null }
    const e = r.error.consume(h => vm.dump(h)) as { name?: string; message?: string; stack?: string } | string
    if (typeof e === 'string') return e
    if (e.message === 'interrupted') return `The script ran for more than ${SCRIPT_MS / 1000} seconds.`
    const line = /script\.js:(\d+)/.exec(e.stack ?? '')?.[1]
    return `${e.name}: ${e.message}${line ? ` (line ${line})` : ''}`
  }
  // The thread ends right after this, so the interpreter's memory goes with it.
  return run(PRELUDE, 'prelude.js') ?? run(script, 'script.js')
}

function summarise(changes: Change[], recalculated: Change[]): string[] {
  const out = [...actions].map(([label, n]) => (/^(Inserted|Deleted) (rows|columns)/.test(label) ? label.replace(/ (row|column)s /, (_, w) => ` ${n} ${w}${n === 1 ? '' : 's'} `) : label))
  for (const [verb, list] of [['Changed', changes], ['Recalculated', recalculated]] as const) for (const tab of new Set(list.map(c => c.tab))) {
    const ranges = list.filter(c => c.tab === tab).map(rectName)
    out.push(`${verb} ${ranges.slice(0, 5).join(', ')}${ranges.length > 5 ? ` and ${ranges.length - 5} more ranges` : ''} in ${tab}`)
  }
  return out
}

/** Existing cells whose content was replaced. Not known once rows, columns or tabs have moved. */
function overwritten(before: Snapshot, after: Snapshot, changes: Change[]): string {
  if ([...actions.keys()].some(a => /^(Inserted|Deleted (?!the chart)|Renamed|Sorted)/.test(a))) return 'Not compared, because cells moved.'
  let count = 0
  const list: string[] = []
  for (const x of changes) {
    const a = before.tabs.find(t => t.name === x.tab)?.cells
    const b = after.tabs.find(t => t.name === x.tab)?.cells
    for (let r = x.r1; a && r <= Math.min(x.r2, a.length - 1); r++) for (let c = x.c1; c <= x.c2; c++) {
      const [p, q] = [a[r]?.[c] ?? null, b?.[r]?.[c] ?? null]
      if (p === null || p === q) continue
      if (++count <= 15) list.push(`${x.tab}!${rectName({ r1: r, c1: c, r2: r, c2: c })}: ${JSON.stringify(p)} became ${JSON.stringify(q)}`)
    }
  }
  return count ? `${count} cells that already had content:\n${list.join('\n')}` : 'None.'
}

const error = await execute(job.script)
const changes = wb.takeChanges()
const recalculated = wb.recalculated(changes)
const snapshot = wb.snapshot()
const touched = wb.tabInfo().flatMap(({ name: tab }) => wb.chartsIn(tab).filter(c => drawn.has(c.id)).map(chart => ({ tab, chart })))
const summary = [...touched.map(({ tab, chart }) => `${drawn.get(chart.id)} the chart "${chartName(chart)}" in ${tab}`), ...summarise(changes, recalculated.changes), ...wb.takeChartNotes()]
const errors = wb.errors()
const shown = changes.slice(0, 12).map(x => `${x.tab}!${rectName(x)}\n${table(wb, x.tab, { ...x, c2: Math.min(x.c2, x.c1 + 29) }, 10, 3)}`)
const charts = [...touched.map(x => chartReport(wb, x.tab, x.chart)), ...behind(wb, changes)]
const report = [
  `<done>\n${summary.join('\n') || 'Nothing changed.'}\n</done>`,
  `<overwritten>\n${overwritten(job.snapshot, snapshot, changes)}\n</overwritten>`,
  `<recalculated count="${recalculated.count}">\n${recalculated.list.join('\n') || 'None.'}\n</recalculated>`,
  `<formula_errors before="${errorsBefore}" after="${errors.count}">\n${errors.list.join('\n')}\n</formula_errors>`,
  ...(shown.length ? [`<changed_cells>\n${shown.join('\n\n')}${changes.length > 12 ? `\n\n(${changes.length - 12} more ranges)` : ''}\n</changed_cells>`] : []),
  ...(charts.length ? [`<charts>\n${charts.join('\n').slice(0, 20_000)}\n</charts>`] : []),
  ...(logs.length ? [`<log>\n${logs.join('\n').slice(0, 40_000)}\n</log>`] : []),
].join('\n')
const outcome: Outcome = { error, changed: edits > 0, snapshot, changes: [...touched.map(({ tab, chart }) => ({ tab, ...covered(wb, tab, chart), chart: chart.id })), ...changes, ...recalculated.changes], summary, report, reply: replied }
parentPort!.postMessage(outcome)
