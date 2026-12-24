import ExcelJS from 'exceljs'
import { splitDelimited } from '../shared/delimited.ts'
import { colName, parseRange, rectName } from '../shared/a1.ts'
import { display, isDateFmt } from '../shared/format.ts'
import type { Raw, Rect, Snapshot, Style, Table } from '../shared/types.ts'
import { clampHeight, filterKey, MAX_COLS, MAX_ROWS, Workbook } from './workbook.ts'
import { chartName, onlyVisible } from './chart-xml.ts'
import { readCharts, type TakenCharts, writeCharts } from './xlsx-charts.ts'
import './xlsx-filters.ts'
import type { AutoFilter, FilterColumn } from './xlsx-filters.ts'

export interface Imported { snapshot: Snapshot; warnings: string[] }

const EPOCH = Date.UTC(1899, 11, 30)
const serial = (d: Date) => (d.getTime() - EPOCH) / 86_400_000
/** Keeps text as text: the formula engine would otherwise read "10%" or "=x" as something else. */
const asText = (s: string) => (/^[^A-Za-zÀ-ÿ]/.test(s) || /^(true|false)$/i.test(s) ? `'${s}` : s)

export async function importXlsx(data: Buffer): Promise<Imported> {
  const file = new ExcelJS.Workbook()
  const taken = await readCharts(data)
  try { await file.xlsx.load(taken.data as never) } catch { throw new Error('This file could not be read as .xlsx.') }
  const snapshot: Snapshot = { styles: [], tabs: [] }
  const known = new Map<string, number>()
  const warnings = new Set(taken.warnings)
  const goodFormulas: { tab: string; r: number; c: number }[] = []

  for (const ws of file.worksheets) {
    const tab: Snapshot['tabs'][number] = { name: ws.name, cells: [], styles: [], widths: {} }
    if (ws.rowCount > MAX_ROWS || ws.columnCount > MAX_COLS) throw new Error(`"${ws.name}" is too large. The limit is ${MAX_ROWS} rows and ${MAX_COLS} columns.`)
    ws.columns?.forEach((col, i) => { if (col.width) tab.widths[i] = Math.round(Math.min(800, Math.max(30, col.width * 7 + 5))) })
    // Excel measures rows in points. The usual height of the file is left to the app, whose rows are taller.
    ws.eachRow({ includeEmpty: true }, (row, rn) => { if (row.height && row.height !== ws.properties.defaultRowHeight) (tab.heights ??= {})[rn - 1] = clampHeight(row.height / .75) })
    ws.eachRow((row, rn) => row.eachCell({ includeEmpty: true }, (cell, cn) => {
      const [r, c] = [rn - 1, cn - 1]
      if (cell.isMerged) {
        warnings.add('Merged cells were split; the value stays in the first cell.')
        if (cell.master !== cell) return
      }
      let numFmt = cell.numFmt && cell.numFmt !== 'General' ? cell.numFmt : undefined
      // Excel's built-in short date follows the reader's country, so use an unambiguous form.
      if (numFmt === 'mm-dd-yy') numFmt = 'yyyy-mm-dd'
      const v = cell.value
      let raw: Raw = null
      if (cell.formula) {
        raw = `=${cell.formula.replace(/_xlfn\.(_xlws\.)?/g, '')}`
        const was = cell.result as unknown
        if (was !== undefined && !(was && typeof was === 'object' && 'error' in was)) goodFormulas.push({ tab: ws.name, r, c })
      } else if (v instanceof Date) { raw = serial(v); numFmt ??= 'yyyy-mm-dd' }
      else if (typeof v === 'number' || typeof v === 'boolean') raw = v
      else if (v !== null && v !== undefined) raw = asText(v && typeof v === 'object' && 'error' in v ? String(v.error) : cell.text)
      if (raw !== null && raw !== '') (tab.cells[r] ??= [])[c] = raw

      const s: Style = {}
      if (cell.font?.bold) s.bold = true
      if (cell.font?.italic) s.italic = true
      const fg = hex(cell.font?.color?.argb)
      if (fg && fg !== '#000000') s.color = fg
      if (cell.fill?.type === 'pattern' && cell.fill.pattern === 'solid') { const bg = hex(cell.fill.fgColor?.argb); if (bg) s.bg = bg }
      const h = cell.alignment?.horizontal
      if (h === 'left' || h === 'center' || h === 'right') s.align = h
      if (cell.alignment?.wrapText) s.wrap = true
      if (numFmt) s.numFmt = numFmt
      const key = JSON.stringify(s)
      if (key !== '{}') {
        if (!known.has(key)) known.set(key, snapshot.styles.push(s) - 1)
        ;(tab.styles[r] ??= [])[c] = known.get(key)!
      }
    }))
    snapshot.tabs.push(dense(tab))
  }
  if (!snapshot.tabs.length) throw new Error('This file has no sheets.')

  const wb = new Workbook(snapshot)
  file.worksheets.forEach((ws, i) => { const tables = readTables(ws, wb); if (tables.length) snapshot.tabs[i].tables = tables })
  addCharts(taken, snapshot, wb, warnings)
  const broken = goodFormulas.filter(({ tab, r, c }) => wb.view(tab, { r1: r, r2: r, c1: c, c2: c })[0][0].e).length
  wb.destroy()
  if (broken) warnings.add(`${broken} formula${broken === 1 ? '' : 's'} could not be calculated here and show${broken === 1 ? 's' : ''} an error. Ask Claude to rewrite ${broken === 1 ? 'it' : 'them'}.`)
  return { snapshot, warnings: [...warnings] }
}

/** Puts the charts in their tabs, and tells which ones will show more than they did. */
function addCharts({ charts, theme, hidden }: TakenCharts, snapshot: Snapshot, wb: Workbook, warnings: Set<string>) {
  if (!charts.size) return
  if (theme) snapshot.theme = theme
  snapshot.nextChart = Math.max(...[...charts.values()].flat().map(c => c.id)) + 1
  const shown = new Workbook(snapshot)
  /** Rows that the file hides and the app shows. Those of a filter stay hidden. */
  const bare = new Map<string, number[]>()
  const rowsOf = (tab: string, rows: number) => { let list = bare.get(tab); if (!list) { const was = hidden.get(tab)!.rows; bare.set(tab, list = was.size && rows ? shown.visibleRows(tab, 0, rows - 1).filter(r => was.has(r)) : []) } return list }
  for (const t of snapshot.tabs) {
    const list = charts.get(t.name)
    if (list) t.charts = list
    for (const c of list ?? []) {
      const more = onlyVisible(c.xml) && c.refs.some(({ tab, areas }) => {
        const was = hidden.get(tab)
        const size = wb.tabInfo().find(x => x.name === tab)!
        return was && areas.some(x => [...was.cols].some(n => n >= x.c1 && n <= x.c2 && n < size.cols) || rowsOf(tab, size.rows).some(n => n >= x.r1 && n <= x.r2))
      })
      if (more) warnings.add(`The chart "${chartName(c)}" in "${t.name}" now also shows rows or columns that were hidden.`)
    }
  }
  shown.destroy()
}

/** The tables of a sheet and its own filter, which is what Google Sheets writes. */
function readTables(ws: ExcelJS.Worksheet, wb: Workbook): Table[] {
  const used = wb.tabInfo().find(t => t.name === ws.name)!
  const models = Object.values((ws as unknown as { tables: Record<string, { model: { autoFilterRef?: string; filterColumns?: FilterColumn[] } }> }).tables ?? {}).map(t => t.model)
  const found: { x: Rect; columns: FilterColumn[] }[] = []
  const add = (ref: string | undefined, columns: FilterColumn[] = []) => {
    if (!ref) return
    const x = parseRange(ref, used)
    x.r2 = Math.min(x.r2, used.rows - 1); x.c2 = Math.min(x.c2, used.cols - 1)
    if (x.r2 > x.r1 && x.c2 >= x.c1) found.push({ x, columns })
  }
  for (const m of models) add(m.autoFilterRef, m.filterColumns)
  const own = ws.autoFilter as unknown as AutoFilter | undefined
  add(own?.ref, own?.columns)
  // A broken file could have tables on top of each other. The first one stays.
  const apart = found.filter(({ x }, i) => !found.slice(0, i).some(({ x: o }) => o.r1 <= x.r2 && x.r1 <= o.r2 && o.c1 <= x.c2 && x.c1 <= o.c2))
  return apart.map(({ x, columns }) => ({ ...x, filters: readFilters(ws, wb, x, columns) })).sort((a, b) => a.r1 - b.r1 || a.c1 - b.c1)
}

function readFilters(ws: ExcelJS.Worksheet, wb: Workbook, x: Rect, columns: FilterColumn[]): Table['filters'] {
  const filters: Table['filters'] = {}
  for (const { colId, filters: listed, blank, rule } of columns) {
    const c = x.c1 + Number(colId)
    if (!rule || !(c <= x.c2)) continue
    const names = new Set(listed?.map(f => f.val))
    // Excel also filters by rules and dates. The rows it left on screen say what those let through.
    const cells = wb.view(ws.name, { r1: x.r1 + 1, r2: x.r2, c1: c, c2: c }).map(([v], i) => ({ key: filterKey(v), hidden: !!ws.getRow(x.r1 + 2 + i).hidden }))
    const values = new Set(cells.filter(v => !v.hidden || (v.key ? names.has(v.key) : blank)).map(v => v.key))
    if (cells.some(v => !values.has(v.key))) filters[c] = { keep: true, values: [...values] }
  }
  return filters
}

/** Sparse arrays become plain ones, so a stored snapshot equals a live one. */
function dense(tab: Snapshot['tabs'][number]) {
  tab.cells = Array.from(tab.cells, row => Array.from(row ?? [], v => v ?? null))
  tab.styles = Array.from(tab.styles, row => Array.from(row ?? [], v => v ?? null))
  return tab
}

const hex = (argb?: string) => (argb && /^[0-9a-f]{8}$/i.test(argb) ? `#${argb.slice(2).toLowerCase()}` : undefined)

/** Excel repairs a file whose table has headers that are empty, repeated, or not plain text. Those lists can only have the filter of the sheet. */
function headersOf(wb: Workbook, tab: string, x: Rect): string[] | null {
  const heads = wb.view(tab, { ...x, r2: x.r1 })[0]
  const names = heads.map(h => String(h.v ?? ''))
  const good = heads.every((h, i) => typeof h.v === 'string' && !h.f && h.v.trim() && h.v.length <= 255 && !/[\r\n\t]/.test(h.v) && names.findIndex(n => n.toLowerCase() === names[i].toLowerCase()) === i)
  return good ? names : null
}

function writeTables(ws: ExcelJS.Worksheet, wb: Workbook, tab: string, tables: Table[], name: () => string) {
  const plain = tables.filter(x => !headersOf(wb, tab, x))
  const size = (x: Rect) => (x.r2 - x.r1 + 1) * (x.c2 - x.c1 + 1)
  const filtered = (x: Table) => (Object.keys(x.filters).length ? 1 : 0)
  // A sheet has one filter of its own. The other lists go as cells, with all their rows on screen, as nothing there would bring them back.
  const [own, ...rest] = plain.sort((a, b) => filtered(b) - filtered(a) || size(b) - size(a))
  for (const x of rest) wb.removeTable(tab, x)
  for (const x of tables) if (!rest.includes(x)) writeTable(ws, wb, tab, x, x === own ? null : name())
}

function writeTable(ws: ExcelJS.Worksheet, wb: Workbook, tab: string, { filters, ...x }: Table, name: string | null) {
  const columns = Array.from({ length: x.c2 - x.c1 + 1 }, (_, i): FilterColumn => {
    const filter = filters[x.c1 + i]
    if (!filter) return { colId: `${i}`, filterButton: true }
    const all = [...new Set(wb.view(tab, { r1: x.r1 + 1, r2: x.r2, c1: x.c1 + i, c2: x.c1 + i }).map(([v]) => filterKey(v)))]
    const listed = new Set(filter.values)
    const shown = all.filter(v => listed.has(v) === filter.keep)
    return { colId: `${i}`, filterButton: true, filters: shown.filter(v => v).map(val => ({ val })), blank: shown.includes('') }
  })
  const names = headersOf(wb, tab, x)
  if (!name || !names) {
    ws.autoFilter = { ref: rectName(x), columns: columns.filter(c => c.filters) } satisfies AutoFilter as never
    return
  }
  ws.addTable({
    name, ref: `${colName(x.c1)}${x.r1 + 1}`, headerRow: true, style: { theme: 'TableStyleMedium2', showRowStripes: true },
    columns: columns.map((c, i) => ({ ...c, name: names[i] })) as never, rows: Array.from({ length: x.r2 - x.r1 }, () => []),
  })
}

export async function exportXlsx(snap: Snapshot): Promise<Buffer> {
  const wb = new Workbook(snap)
  const file = new ExcelJS.Workbook()
  if (snap.theme) (file as unknown as { _themes: Record<string, string> })._themes = { theme1: snap.theme }
  let count = 0
  for (const t of wb.tabInfo()) {
    const ws = file.addWorksheet(t.name)
    for (const [c, px] of Object.entries(t.widths)) ws.getColumn(Number(c) + 1).width = (px - 5) / 7
    for (const [r, px] of Object.entries(t.heights ?? {})) ws.getRow(Number(r) + 1).height = px * .75
    if (!t.rows || !t.cols) continue
    if (t.tables) writeTables(ws, wb, t.name, t.tables, () => `Table${++count}`)
    wb.view(t.name, { r1: 0, c1: 0, r2: t.rows - 1, c2: t.cols - 1 }).forEach((row, r) => row.forEach(({ v, f, e, s }, c) => {
      if (v === null && !f && !s) return
      const cell = ws.getCell(r + 1, c + 1)
      if (f) cell.value = { formula: f.slice(1), result: e ? ({ error: v } as never) : (v ?? undefined) } as ExcelJS.CellFormulaValue
      else cell.value = v
      if (!s) return
      if (s.bold || s.italic || s.color) cell.font = { bold: s.bold, italic: s.italic, ...(s.color && { color: { argb: `FF${s.color.slice(1)}` } }) }
      if (s.bg) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${s.bg.slice(1)}` } }
      if (s.align || s.wrap) cell.alignment = { horizontal: s.align, wrapText: s.wrap }
      if (s.numFmt) cell.numFmt = s.numFmt
    }))
    for (const [a, b] of wb.hiddenRows(t.name)) for (let r = a; r <= b; r++) ws.getRow(r + 1).hidden = true
  }
  const out = await writeCharts(Buffer.from(await file.xlsx.writeBuffer()), snap, (ref, vertical, every) => wb.chartCells(ref, vertical, every))
  wb.destroy()
  return out
}

export function parseCsv(text: string): { rows: string[][]; delimiter: string } {
  const src = text.replace(/^\uFEFF/, '')
  const first = src.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, '')
  const delimiter = [';', '\t', ','].map(d => ({ d, n: first.split(d).length })).sort((a, b) => b.n - a.n)[0].d
  return { rows: splitDelimited(src, delimiter), delimiter }
}

export function importCsv(data: Buffer, name: string): Imported {
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(data) } catch { text = new TextDecoder('windows-1252').decode(data) }
  const { rows, delimiter } = parseCsv(text)
  if (rows.length > MAX_ROWS || rows.some(r => r.length > MAX_COLS)) throw new Error(`This file is too large. The limit is ${MAX_ROWS} rows and ${MAX_COLS} columns.`)
  // Brazilian and European files: 1.234,56
  const commaDecimal = /^-?(\d{1,3}(\.\d{3})+|\d+),\d+$/
  const european = delimiter !== ',' && rows.some(r => r.some(v => commaDecimal.test(v)))
  const cells = rows.map(r => r.map((v): Raw => {
    if (v === '') return null
    if (european) {
      if (commaDecimal.test(v)) return Number(v.replaceAll('.', '').replace(',', '.'))
      if (/^-?\d{1,3}(\.\d{3})+$/.test(v)) return Number(v.replaceAll('.', ''))
    }
    return /^[=']/.test(v) ? `'${v}` : v
  }))
  const tab = name.replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31) || 'Sheet1'
  const wb = new Workbook({ styles: [], tabs: [{ name: tab, cells: [], styles: [], widths: {} }] })
  if (cells.some(r => r.length)) wb.setCells(tab, 'A1', cells)
  const snapshot = wb.snapshot()
  wb.destroy()
  return { snapshot, warnings: [] }
}

export function exportCsv(snap: Snapshot, tab: string): string {
  const wb = new Workbook(snap)
  const t = wb.tabInfo().find(x => x.name === tab)
  if (!t) throw new Error(`There is no tab named "${tab}".`)
  const rows = t.rows && t.cols ? wb.view(tab, { r1: 0, c1: 0, r2: t.rows - 1, c2: t.cols - 1 }) : []
  wb.destroy()
  return '\uFEFF' + rows.map(r => r.map(c => {
    const s = isDateFmt(c.s?.numFmt) ? display(c) : typeof c.v === 'number' ? String(c.v) : display({ v: c.v })
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s
  }).join(',')).join('\r\n')
}
