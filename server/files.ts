import ExcelJS from 'exceljs'
import { display, isDateFmt } from '../shared/format.ts'
import type { Raw, Snapshot, Style } from '../shared/types.ts'
import { MAX_COLS, MAX_ROWS, Workbook } from './workbook.ts'

export interface Imported { snapshot: Snapshot; warnings: string[] }

const EPOCH = Date.UTC(1899, 11, 30)
const serial = (d: Date) => (d.getTime() - EPOCH) / 86_400_000
/** Keeps text as text: the formula engine would otherwise read "10%" or "=x" as something else. */
const asText = (s: string) => (/^[^A-Za-zÀ-ÿ]/.test(s) || /^(true|false)$/i.test(s) ? `'${s}` : s)

export async function importXlsx(data: Buffer): Promise<Imported> {
  const file = new ExcelJS.Workbook()
  try { await file.xlsx.load(data as never) } catch { throw new Error('This file could not be read as .xlsx.') }
  const snapshot: Snapshot = { styles: [], tabs: [] }
  const known = new Map<string, number>()
  const warnings = new Set<string>()
  const goodFormulas: { tab: string; r: number; c: number }[] = []

  for (const ws of file.worksheets) {
    const tab: Snapshot['tabs'][number] = { name: ws.name, cells: [], styles: [], widths: {} }
    if (ws.rowCount > MAX_ROWS || ws.columnCount > MAX_COLS) throw new Error(`"${ws.name}" is too large. The limit is ${MAX_ROWS} rows and ${MAX_COLS} columns.`)
    ws.columns?.forEach((col, i) => { if (col.width) tab.widths[i] = Math.round(Math.min(800, Math.max(30, col.width * 7 + 5))) })
    if (ws.getImages().length) warnings.add('Images were left out.')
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
  const broken = goodFormulas.filter(({ tab, r, c }) => wb.view(tab, { r1: r, r2: r, c1: c, c2: c })[0][0].e).length
  wb.destroy()
  if (broken) warnings.add(`${broken} formula${broken === 1 ? '' : 's'} could not be calculated here and show${broken === 1 ? 's' : ''} an error. Ask Claude to rewrite ${broken === 1 ? 'it' : 'them'}.`)
  return { snapshot, warnings: [...warnings] }
}

/** Sparse arrays become plain ones, so a stored snapshot equals a live one. */
function dense(tab: Snapshot['tabs'][number]) {
  tab.cells = Array.from(tab.cells, row => Array.from(row ?? [], v => v ?? null))
  tab.styles = Array.from(tab.styles, row => Array.from(row ?? [], v => v ?? null))
  return tab
}

const hex = (argb?: string) => (argb && /^[0-9a-f]{8}$/i.test(argb) ? `#${argb.slice(2).toLowerCase()}` : undefined)

export async function exportXlsx(snap: Snapshot): Promise<Buffer> {
  const wb = new Workbook(snap)
  const file = new ExcelJS.Workbook()
  for (const t of wb.tabInfo()) {
    const ws = file.addWorksheet(t.name)
    for (const [c, px] of Object.entries(t.widths)) ws.getColumn(Number(c) + 1).width = (px - 5) / 7
    if (!t.rows || !t.cols) continue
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
  }
  wb.destroy()
  return Buffer.from(await file.xlsx.writeBuffer())
}

export function parseCsv(text: string): { rows: string[][]; delimiter: string } {
  const src = text.replace(/^\uFEFF/, '')
  const first = src.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, '')
  const delimiter = [';', '\t', ','].map(d => ({ d, n: first.split(d).length })).sort((a, b) => b.n - a.n)[0].d
  const rows: string[][] = []
  let row: string[] = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (quoted) {
      if (ch !== '"') cur += ch
      else if (src[i + 1] === '"') { cur += '"'; i++ }
      else quoted = false
    } else if (ch === '"' && cur === '') quoted = true
    else if (ch === delimiter) { row.push(cur); cur = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      row.push(cur); rows.push(row); row = []; cur = ''
    } else cur += ch
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row) }
  return { rows, delimiter }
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
