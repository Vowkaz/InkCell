import { DetailedCellError, HyperFormula, type RawCellContent, type SimpleCellAddress, type SimpleCellRange } from 'hyperformula'
import { cellName, colName, parseRange } from '../shared/a1.ts'
import { display, isDateFmt } from '../shared/format.ts'
import type { CellView, Change, Chart, ChartAt, ChartRef, ChartView, Corner, ColumnValue, Filter, Raw, Rect, Snapshot, Stats, Style, TabInfo, Table } from '../shared/types.ts'
import { readLook, readPalette } from './chart-look.ts'
import { type Cells, type ChartEdit, createChart, editChart, type NewChart } from './chart-write.ts'
import { chartName, dropRefs, LAST_COL, LAST_ROW, MAX_CHARTS, readRef, writeRef } from './chart-xml.ts'

export const MAX_ROWS = 200_000
export const MAX_COLS = 1_000
/** From one line of text without margins to the tallest row Excel takes. */
export const clampHeight = (px: number) => Math.round(Math.min(545, Math.max(21, px)))
const MAX_FILL_CELLS = 1_000_000

const HF_CONFIG = {
  licenseKey: 'gpl-v3',
  maxRows: MAX_ROWS,
  maxColumns: MAX_COLS,
  undoLimit: 0,
  dateFormats: ['YYYY-MM-DD', 'DD/MM/YYYY'],
}

interface Tab { name: string; id: number; styles: (Style | undefined)[][]; widths: Record<number, number>; heights: Record<number, number>; tables: Table[]; charts: Chart[] }

const plain = (x: unknown): Raw => (x instanceof DetailedCellError ? x.value : ((x ?? null) as Raw))
const area = (x: Rect) => (x.r2 - x.r1 + 1) * (x.c2 - x.c1 + 1)

const overlap = (a: Rect, b: Rect) => a.r1 <= b.r2 && b.r1 <= a.r2 && a.c1 <= b.c2 && b.c1 <= a.c2
const TOTAL = /^\s*((sub|grand )?total|soma\b|итого|всего|合计|合計)/i
/** Rows of the same tab that a formula refers to, first and last. */
function rowsIn(formula: string): [number, number][] {
  const refs = formula.replace(/"[^"]*"/g, '').matchAll(/(?<![\w.!:$'])\$?[A-Z]{1,3}\$?(\d+)(?::\$?[A-Z]{1,3}\$?(\d+))?(?![\w(])/g)
  return [...refs].map(m => { const [a, b] = [Number(m[1]) - 1, Number(m[2] ?? m[1]) - 1]; return [Math.min(a, b), Math.max(a, b)] })
}

const NO_LIST = 'No list was found here. Select it with its headers in the first row.'
/** What a filter calls a cell: the text it shows, whatever the reader's language. */
export const filterKey = (c: CellView) => display(c)

const rank = (v: Raw) => (v === null || v === '' ? 3 : typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : 2)
const collator = new Intl.Collator('pt-BR', { numeric: true })
/** Numbers, then text, then true and false. Blanks come last in both directions. */
function compare(p: Raw, q: Raw, dir = 1): number {
  const byRank = rank(p) - rank(q)
  if (byRank) return rank(p) === 3 || rank(q) === 3 ? byRank : byRank * dir
  return (typeof p === 'number' ? p - (q as number) : collator.compare(String(p), String(q))) * dir
}

/** Text that only looks like a number (codes, long ids, phone numbers) must not lose digits. */
export function keepsAsText(s: string): boolean {
  return /^0\d+$/.test(s) || /^\d{16,}$/.test(s) || /^\+\d+$/.test(s)
}

/** Grows `a` to cover `b` when together they form one rectangle. */
function join(a: Rect, b: Rect): boolean {
  const rows = a.r1 === b.r1 && a.r2 === b.r2 && b.c1 <= a.c2 + 1 && b.c2 >= a.c1 - 1
  const cols = a.c1 === b.c1 && a.c2 === b.c2 && b.r1 <= a.r2 + 1 && b.r2 >= a.r1 - 1
  const within = b.r1 >= a.r1 && b.r2 <= a.r2 && b.c1 >= a.c1 && b.c2 <= a.c2
  if (!rows && !cols && !within) return false
  a.r1 = Math.min(a.r1, b.r1); a.r2 = Math.max(a.r2, b.r2); a.c1 = Math.min(a.c1, b.c1); a.c2 = Math.max(a.c2, b.c2)
  return true
}

function coalesce(list: Change[]): Change[] {
  let out = list.map(x => ({ ...x }))
  for (const order of [(a: Change, b: Change) => a.r1 - b.r1 || a.r2 - b.r2 || a.c1 - b.c1, (a: Change, b: Change) => a.c1 - b.c1 || a.c2 - b.c2 || a.r1 - b.r1]) {
    const next: Change[] = []
    for (const x of out.sort((a, b) => a.tab.localeCompare(b.tab) || order(a, b))) {
      const last = next.at(-1)
      if (!(last?.tab === x.tab && join(last, x))) next.push(x)
    }
    out = next
  }
  return out.sort((a, b) => a.tab.localeCompare(b.tab) || a.c1 - b.c1 || a.r1 - b.r1)
}

/** A workbook in memory. HyperFormula owns cell contents; styles, widths and heights live beside it. */
export class Workbook {
  private hf: HyperFormula
  private tabs: Tab[]
  private touched: Change[] = []
  private theme?: string
  private nextChart = 1
  private chartNotes: string[] = []
  /** The hidden rows of each tab, while many charts are read at once. */
  private hiddenNow?: Map<string, [number, number][]>
  /** Values when tracking started, by tab id, kept in current coordinates. */
  private before = new Map<number, Raw[][]>()

  constructor(snap: Snapshot) {
    const sheets: Record<string, RawCellContent[][]> = {}
    for (const t of snap.tabs) sheets[t.name] = t.cells
    this.hf = HyperFormula.buildFromSheets(sheets, HF_CONFIG)
    this.tabs = snap.tabs.map(t => ({
      name: t.name,
      id: this.hf.getSheetId(t.name)!,
      styles: t.styles.map(row => (row ?? []).map(i => (i == null ? undefined : snap.styles[i]))),
      widths: { ...t.widths },
      heights: { ...t.heights },
      tables: structuredClone(t.tables ?? (t.table ? [t.table] : [])),
      charts: structuredClone(t.charts ?? []),
    }))
    this.theme = snap.theme
    this.nextChart = snap.nextChart ?? 1
  }

  static empty(): Snapshot {
    return { styles: [], tabs: [{ name: 'Sheet1', cells: [], styles: [], widths: {} }] }
  }

  destroy() { this.hf.destroy() }

  snapshot(): Snapshot {
    const styles: Style[] = []
    const seen = new Map<string, number>()
    const index = (s: Style | undefined) => {
      if (!s) return null
      const key = JSON.stringify(s)
      let i = seen.get(key)
      if (i === undefined) { i = styles.push(s) - 1; seen.set(key, i) }
      return i
    }
    return {
      tabs: this.tabs.map(t => ({
        name: t.name,
        cells: this.hf.getSheetSerialized(t.id) as Raw[][],
        styles: Array.from(t.styles, row => Array.from(row ?? [], index)),
        widths: { ...t.widths },
        ...(Object.keys(t.heights).length && { heights: { ...t.heights } }),
        ...(t.tables.length && { tables: structuredClone(t.tables) }),
        ...(t.charts.length && { charts: structuredClone(t.charts) }),
      })),
      styles,
      ...(this.theme && { theme: this.theme }),
      ...(this.nextChart > 1 && { nextChart: this.nextChart }),
    }
  }

  tabInfo(): TabInfo[] {
    return this.tabs.map(t => ({ name: t.name, ...this.size(t), widths: { ...t.widths }, ...(Object.keys(t.heights).length && { heights: { ...t.heights } }), ...(t.tables.length && { tables: structuredClone(t.tables) }), ...(t.charts.length && { charts: t.charts.length }) }))
  }

  /** Ranges changed since the last call, in current coordinates. */
  takeChanges(): Change[] {
    const out = coalesce(this.touched)
    this.touched = []
    return out
  }

  /** Remembers every value, so that `recalculated` can tell what changed since. */
  trackValues() {
    this.before = new Map(this.tabs.map(t => [t.id, this.hf.getSheetValues(t.id).map(row => row.map(plain))]))
  }

  /** Cells whose result changed since `trackValues` although nothing in `written` covers them. */
  recalculated(written: Change[], limit = 20): { changes: Change[]; count: number; list: string[] } {
    const unstable = this.unstable()
    const found: Change[] = []
    const list: string[] = []
    for (const t of this.tabs) {
      const old = this.before.get(t.id)
      if (!old) continue
      const own = written.filter(x => x.tab === t.name)
      this.hf.getSheetValues(t.id).forEach((row, r) => row.forEach((value, c) => {
        const [a, b] = [old[r]?.[c] ?? null, plain(value)]
        if (a === b || unstable.has(`${t.id}:${r}:${c}`) || own.some(x => r >= x.r1 && r <= x.r2 && c >= x.c1 && c <= x.c2)) return
        found.push({ tab: t.name, r1: r, c1: c, r2: r, c2: c })
        if (list.length < limit) list.push(`${t.name}!${cellName(r, c)}: ${JSON.stringify(a)} became ${JSON.stringify(b)}`)
      }))
    }
    return { changes: coalesce(found), count: found.length, list }
  }

  /** Cells that get a new result on every calculation, and all that depend on them. */
  private unstable(): Set<string> {
    const seen = new Set<string>()
    const queue: (SimpleCellAddress | SimpleCellRange)[] = []
    for (const t of this.tabs) this.hf.getSheetFormulas(t.id).forEach((row, r) => row.forEach((f, c) => {
      if (f && /\b(NOW|RAND|RANDBETWEEN)\(/i.test(f)) queue.push({ sheet: t.id, row: r, col: c })
    }))
    for (let x = queue.pop(); x; x = queue.pop()) {
      const key = 'start' in x ? `${x.start.sheet}:${x.start.row}:${x.start.col}:${x.end.row}:${x.end.col}` : `${x.sheet}:${x.row}:${x.col}`
      if (seen.has(key)) continue
      seen.add(key)
      queue.push(...this.hf.getCellDependents(x))
    }
    return seen
  }

  /** Every cell that shows an error, up to a limit, and how many there are. */
  errors(limit = 20): { count: number; list: string[] } {
    let count = 0
    const list: string[] = []
    for (const t of this.tabs) {
      const { height, width } = this.hf.getSheetDimensions(t.id)
      for (let r = 0; r < height; r++) for (let c = 0; c < width; c++) {
        const at = { sheet: t.id, row: r, col: c }
        const v = this.hf.getCellValue(at)
        if (v instanceof DetailedCellError && ++count <= limit) list.push(`${t.name}!${cellName(r, c)} ${v.value} (${this.hf.getCellFormula(at) ?? ''})`)
      }
    }
    return { count, list }
  }

  range(tab: string, text: string): Rect { return this.parse(this.tab(tab), text) }

  view(tabName: string, x: Rect): CellView[][] {
    const t = this.tab(tabName)
    const out: CellView[][] = []
    for (let r = x.r1; r <= x.r2; r++) {
      const row: CellView[] = []
      for (let c = x.c1; c <= x.c2; c++) row.push(this.cell(t, r, c))
      out.push(row)
    }
    return out
  }

  search(query: string, tabName?: string, limit = 100): { tab: string; cell: string; value: Raw }[] {
    const q = query.toLowerCase()
    const hits: { tab: string; cell: string; value: Raw }[] = []
    for (const t of tabName ? [this.tab(tabName)] : this.tabs) {
      const { rows, cols } = this.size(t)
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        const { v, f } = this.cell(t, r, c)
        if (v === null && !f) continue
        if (String(v).toLowerCase().includes(q) || f?.toLowerCase().includes(q)) {
          hits.push({ tab: t.name, cell: cellName(r, c), value: v })
          if (hits.length >= limit) return hits
        }
      }
    }
    return hits
  }

  calculate(tabName: string, formula: string): Raw | Raw[][] {
    const v = this.hf.calculateFormula(formula, this.tab(tabName).id)
    return Array.isArray(v) ? v.map(row => row.map(plain)) : plain(v)
  }

  /** Writes a block and returns the cells that now show an error. */
  setCells(tabName: string, start: string, values: Raw[][]): string[] {
    const t = this.tab(tabName)
    const { r1, c1 } = this.parse(t, start)
    const cols = Math.max(0, ...values.map(v => v.length))
    if (!cols) throw new Error('No values were given.')
    const x = { r1, c1, r2: r1 + values.length - 1, c2: c1 + cols - 1 }
    this.checkBounds(x)
    values.forEach((row, i) => {
      if (row.length) this.hf.setCellContents({ sheet: t.id, row: r1 + i, col: c1 }, [row.map(v => (typeof v === 'string' && keepsAsText(v) ? `'${v}` : v === '' ? null : v))])
    })
    values.forEach((row, i) => row.forEach((v, j) => { if (typeof v === 'string') this.normalise(t, r1 + i, c1 + j) }))
    this.touch(t, x)
    return this.errorsIn(t, x)
  }

  clear(tabName: string, range: string, formats: boolean) {
    const t = this.tab(tabName)
    const x = this.clip(t, this.parse(t, range))
    if (!x) return
    this.write(t, x, Array.from({ length: x.r2 - x.r1 + 1 }, () => Array(x.c2 - x.c1 + 1).fill(null)))
    if (formats) for (let r = x.r1; r <= x.r2; r++) for (let c = x.c1; c <= x.c2; c++) if (t.styles[r]) delete t.styles[r][c]
    this.touch(t, x)
  }

  /** Copies source over target, repeating it to fill. Relative references move with it. */
  fill(tabName: string, source: string, target: string, valuesOnly: boolean, targetTab = tabName): string[] {
    const from = this.tab(tabName)
    const to = this.tab(targetTab)
    const s = this.parse(from, source)
    let d = this.parse(to, target)
    const sh = s.r2 - s.r1 + 1
    const sw = s.c2 - s.c1 + 1
    if (area(d) === 1) d = { ...d, r2: d.r1 + sh - 1, c2: d.c1 + sw - 1 }
    this.checkBounds(d)
    if (area(d) > MAX_FILL_CELLS) throw new Error('That range is too large to fill at once.')
    let block: RawCellContent[][]
    if (valuesOnly) {
      const v = this.view(from.name, s)
      block = Array.from({ length: d.r2 - d.r1 + 1 }, (_, i) => Array.from({ length: d.c2 - d.c1 + 1 }, (_, j) => {
        const x = v[i % sh][j % sw].v
        return typeof x === 'string' ? `'${x}` : x
      }))
    } else {
      block = this.hf.getFillRangeData(this.hfRange(from, s), this.hfRange(to, d), true)
    }
    const styles = Array.from({ length: sh }, (_, i) => Array.from({ length: sw }, (_, j) => from.styles[s.r1 + i]?.[s.c1 + j]))
    this.write(to, d, block)
    for (let r = d.r1; r <= d.r2; r++) for (let c = d.c1; c <= d.c2; c++) {
      const style = styles[(r - d.r1) % sh][(c - d.c1) % sw]
      if (style) (to.styles[r] ??= [])[c] = style
    }
    this.touch(to, d)
    return this.errorsIn(to, d)
  }

  sort(tabName: string, range: string, keys: { column: string; descending?: boolean }[]) {
    const t = this.tab(tabName)
    const x = this.clip(t, this.parse(t, range))
    if (!x) return
    const cols = keys.map(k => {
      const c = this.parse(t, `${k.column}1`).c1
      if (c < x.c1 || c > x.c2) throw new Error(`Column ${k.column} is outside ${range}.`)
      return { c, dir: k.descending ? -1 : 1 }
    })
    const rows = Array.from({ length: x.r2 - x.r1 + 1 }, (_, i) => ({ r: x.r1 + i, k: cols.map(k => this.cell(t, x.r1 + i, k.c).v) }))
    rows.sort((a, b) => {
      for (let i = 0; i < cols.length; i++) {
        const d = compare(a.k[i], b.k[i], cols[i].dir)
        if (d) return d
      }
      return a.r - b.r
    })
    const block = rows.map(({ r }, i) =>
      this.hf.getFillRangeData(this.hfRange(t, { ...x, r1: r, r2: r }), this.hfRange(t, { ...x, r1: x.r1 + i, r2: x.r1 + i }), true)[0])
    const styles = rows.map(({ r }) => Array.from({ length: x.c2 - x.c1 + 1 }, (_, j) => t.styles[r]?.[x.c1 + j]))
    this.write(t, x, block)
    styles.forEach((row, i) => row.forEach((s, j) => { (t.styles[x.r1 + i] ??= [])[x.c1 + j] = s }))
    this.touch(t, x)
  }

  /** The list a table would cover: the selection, or what surrounds a single cell, without a title above or a total below. */
  detectTable(tabName: string, at: Rect): Rect {
    const t = this.tab(tabName)
    const { rows, cols } = this.size(t)
    const x = { ...at }
    const row = (r: number) => this.count(t, x, r) > 0
    const col = (c: number) => { for (let r = x.r1; r <= x.r2; r++) if (this.filled(t, r, c)) return true; return false }
    const trim = () => {
      while (x.r1 < x.r2 && !row(x.r1)) x.r1++
      while (x.r2 > x.r1 && !row(x.r2)) x.r2--
      while (x.c1 < x.c2 && !col(x.c1)) x.c1++
      while (x.c2 > x.c1 && !col(x.c2)) x.c2--
    }
    if (x.r1 >= rows || x.c1 >= cols) throw new Error(NO_LIST)
    if (area(at) > 1) {
      Object.assign(x, this.clip(t, at))
      trim()
      // Only the records were selected, and their headers are right above.
      if (x.r1 > 0 && !this.headerLike(t, x, x.r1) && this.headerLike(t, x, x.r1 - 1)) x.r1--
      if (x.r2 === x.r1) throw new Error(NO_LIST)
      return x
    }
    for (let grew = true; grew;) {
      grew = false
      while (x.r1 > 0 && row(x.r1 - 1)) { x.r1--; grew = true }
      while (x.r2 < rows - 1 && row(x.r2 + 1)) { x.r2++; grew = true }
      while (x.c1 > 0 && col(x.c1 - 1)) { x.c1--; grew = true }
      while (x.c2 < cols - 1 && col(x.c2 + 1)) { x.c2++; grew = true }
    }
    // A cell on the blank row or column between two lists reaches both. The one above, or to the left, is meant.
    const from = (r: number, c: number) => this.detectTable(tabName, { r1: r, c1: c, r2: r, c2: c })
    if (!row(at.r1)) for (const r of [at.r1 - 1, at.r1 + 1]) if (r >= x.r1 && r <= x.r2) for (let c = x.c1; c <= x.c2; c++) if (this.filled(t, r, c)) return from(r, c)
    if (!col(at.c1)) for (const c of [at.c1 - 1, at.c1 + 1]) if (c >= x.c1 && c <= x.c2) for (let r = x.r1; r <= x.r2; r++) if (this.filled(t, r, c)) return from(r, c)
    trim()
    if (x.c2 > x.c1) {
      let r = x.r1
      while (r < x.r2 && this.count(t, x, r) === 1) r++
      // Below its title a list has headers, or goes straight to the records. Then the title is the header.
      if (r < x.r2 && this.headerLike(t, x, r)) x.r1 = r
      else if (r > x.r1) x.r1 = r - 1
    }
    if (!this.headerLike(t, x, x.r1)) throw new Error(NO_LIST)
    const last = x.r2
    while (x.r2 - x.r1 > 1 && this.namedTotal(t, x, x.r2)) x.r2--
    if (x.r2 === last && x.r2 - x.r1 > 1 && this.addsUp(t, x, x.r2)) x.r2--
    if (x.r2 === x.r1) throw new Error(NO_LIST)
    return x
  }

  private filled(t: Tab, r: number, c: number) { const v = this.hf.getCellValue({ sheet: t.id, row: r, col: c }); return v !== null && v !== '' }
  private count(t: Tab, x: Rect, r: number) { let n = 0; for (let c = x.c1; c <= x.c2; c++) if (this.filled(t, r, c)) n++; return n }

  /** Headers are text, dates or years. An amount means the row is a record. */
  private headerLike(t: Tab, x: Rect, r: number): boolean {
    let any = false
    for (let c = x.c1; c <= x.c2; c++) {
      if (!this.filled(t, r, c)) continue
      const { v, e, s } = this.cell(t, r, c)
      const year = Number.isInteger(v) && (v as number) >= 1900 && (v as number) <= 2100 && (!s?.numFmt || s.numFmt === '0')
      if (e || !(typeof v === 'string' || year || (typeof v === 'number' && isDateFmt(s?.numFmt)))) return false
      any = true
    }
    return any
  }

  /** A row called "Total". A record can start with that word too, so a longer name needs a formula or bold text. */
  private namedTotal(t: Tab, x: Rect, r: number): boolean {
    let label: CellView | undefined
    let formula = false
    for (let c = x.c1; c <= x.c2; c++) {
      const cell = this.cell(t, r, c)
      if (cell.f) formula = true
      else if (!label && typeof cell.v === 'string' && cell.v) label = cell
    }
    return !!label && TOTAL.test(String(label.v)) && (formula || !!label.s?.bold || /^\s*(\S+|grand total|total geral)\s*:?\s*$/i.test(String(label.v)))
  }

  /** The row has a formula over several other rows of the list, and it is not a formula that the whole column repeats. */
  private addsUp(t: Tab, x: Rect, r: number): boolean {
    for (let c = x.c1; c <= x.c2; c++) {
      const f = this.hf.getCellFormula({ sheet: t.id, row: r, col: c })
      if (!f) continue
      const others = new Set<number>()
      for (const [a, b] of rowsIn(f)) for (let i = Math.max(a, x.r1 + 1); i <= Math.min(b, x.r2) && others.size < 2; i++) if (i !== r) others.add(i)
      if (others.size < 2) continue
      /** The next cell of the column that is not blank, in one direction, has the same formula for its own row. */
      const same = (by: number) => {
        let n = r + by
        while (n > x.r1 && n <= x.r2 && !this.filled(t, n, c)) n += by
        if (n <= x.r1 || n > x.r2) return false
        const there = { r1: n, r2: n, c1: c, c2: c }
        return this.hf.getCellFormula({ sheet: t.id, row: n, col: c }) === this.hf.getFillRangeData(this.hfRange(t, { ...there, r1: r, r2: r }), this.hfRange(t, there), true)[0][0]
      }
      if (!same(-1) && !same(1)) return true
    }
    return false
  }

  /** Runs of records, as first and last. Titles of sections and totals stand between them and stay where they are when sorting. */
  private records(t: Tab, x: Rect): [number, number][] {
    const look = (r: number) => { const s = t.styles[r]?.[x.c1]; return `${!!s?.bold} ${s?.bg ?? ''}` }
    const fixed = new Set<number>()
    const alone: number[] = []
    const usual = new Set(['false '])
    for (let r = x.r1 + 1; r <= x.r2; r++) {
      const n = this.count(t, x, r)
      if (n === 1 && x.c2 > x.c1 && typeof this.cell(t, r, x.c1).v === 'string' && this.filled(t, r, x.c1)) alone.push(r)
      else if (n && (this.namedTotal(t, x, r) || this.addsUp(t, x, r))) fixed.add(r)
      else if (n) usual.add(look(r))
    }
    // A name with nothing beside it can be a record still to be filled in. The title of a section looks different from the records.
    for (const r of alone) if (!usual.has(look(r))) fixed.add(r)
    const out: [number, number][] = []
    for (let r = x.r1 + 1; r <= x.r2; r++) {
      if (fixed.has(r)) continue
      const last = out.at(-1)
      if (last?.[1] === r - 1) last[1] = r
      else out.push([r, r])
    }
    return out
  }

  /** Makes a range a table, in place of those it overlaps. Cells do not change. */
  setTable(tabName: string, at: Rect): Rect {
    const t = this.tab(tabName)
    const x = this.clip(t, at)
    if (!x || x.r2 === x.r1) throw new Error(NO_LIST)
    const old = t.tables.filter(o => overlap(o, x))
    const filters = Object.fromEntries(old.flatMap(o => Object.entries(o.filters)).filter(([c]) => Number(c) >= x.c1 && Number(c) <= x.c2))
    for (const o of old) if (o.r1 === x.r1 && x.c1 <= o.c1 && x.c2 >= o.c2 && x.r2 > o.r2) this.growCharts(t.name, o, x.r2)
    t.tables = [...t.tables.filter(o => !old.includes(o)), { r1: x.r1, c1: x.c1, r2: x.r2, c2: x.c2, filters }].sort((a, b) => a.r1 - b.r1 || a.c1 - b.c1)
    return x
  }

  /** The tables that a range touches, or all of them, go back to plain cells. */
  removeTable(tabName: string, at: Rect | null) {
    const t = this.tab(tabName)
    const left = at ? t.tables.filter(o => !overlap(o, at)) : []
    if (left.length === t.tables.length) throw new Error(`There is no table in ${t.name}.`)
    t.tables = left
  }

  /** New rows right below a table and new columns right beside it join it, unless the row looks like a total. */
  growTable(tabName: string, x: Rect) {
    const t = this.tab(tabName)
    for (const table of t.tables) {
      const below = x.r1 > table.r1 && x.r1 <= table.r2 + 1 && x.r2 > table.r2 && x.c1 >= table.c1 && x.c1 <= table.c2
      const beside = x.c1 >= table.c1 && x.c1 <= table.c2 + 1 && x.c2 > table.c2 && x.r1 >= table.r1 && x.r1 <= table.r2
      const next = { ...table, r2: below ? x.r2 : table.r2, c2: beside ? x.c2 : table.c2 }
      if (!below && !beside) continue
      if (t.tables.some(o => o !== table && overlap(o, next))) continue
      // Cells that were already there were left out of the table on purpose.
      const had = (r: number, c: number) => (r < x.r1 || r > x.r2 || c < x.c1 || c > x.c2) && this.filled(t, r, c)
      let taken = false
      if (below) for (let c = table.c1; c <= table.c2; c++) taken ||= had(table.r2 + 1, c)
      if (beside) for (let r = table.r1; r <= table.r2; r++) taken ||= had(r, table.c2 + 1)
      if (taken || (below && (this.namedTotal(t, next, table.r2 + 1) || this.addsUp(t, next, table.r2 + 1)))) continue
      if (below) this.growCharts(t.name, table, next.r2)
      table.r2 = next.r2; table.c2 = next.c2
    }
  }

  /** The table with a column. A row tells apart tables that share it. */
  tableAt(tabName: string, c: number, r?: number): { t: Tab; table: Table } {
    const t = this.tab(tabName)
    if (!t.tables.length) throw new Error(`There is no table in ${t.name}.`)
    const found = t.tables.filter(x => c >= x.c1 && c <= x.c2 && (r === undefined || (r >= x.r1 && r <= x.r2)))
    if (!found.length) throw new Error(`Column ${colName(c)} is outside the table.`)
    if (found.length > 1) throw new Error(`Column ${colName(c)} is in more than one table. Name a cell of the one you mean.`)
    return { t, table: found[0] }
  }

  /** Sorts the records between one title or total and the next. */
  sortTable(tabName: string, c: number, descending: boolean, r?: number) {
    const { t, table } = this.tableAt(tabName, c, r)
    for (const [a, b] of this.records(t, table)) if (b > a) this.sort(tabName, `${cellName(a, table.c1)}:${cellName(b, table.c2)}`, [{ column: colName(c), descending }])
  }

  setFilter(tabName: string, c: number, filter: Filter | null, r?: number) {
    const { table } = this.tableAt(tabName, c, r)
    if (filter && (filter.keep || filter.values.length)) table.filters[c] = { keep: filter.keep, values: [...new Set(filter.values)] }
    else delete table.filters[c]
  }

  /** Rows the filters leave out now, as first and last of each run. */
  hiddenRows(tabName: string): [number, number][] {
    const known = this.hiddenNow?.get(tabName)
    if (known) return known
    const t = this.tab(tabName)
    const rows = new Set<number>()
    for (const table of t.tables) {
      const filters = Object.entries(table.filters).map(([c, f]) => ({ c: Number(c), keep: f.keep, values: new Set(f.values) }))
      if (filters.length) for (let r = table.r1 + 1; r <= table.r2; r++) if (!filters.every(f => f.values.has(filterKey(this.cell(t, r, f.c))) === f.keep)) rows.add(r)
    }
    const out: [number, number][] = []
    for (const r of [...rows].sort((a, b) => a - b)) {
      const last = out.at(-1)
      if (last?.[1] === r - 1) last[1] = r
      else out.push([r, r])
    }
    this.hiddenNow?.set(tabName, out)
    return out
  }

  visibleRows(tabName: string, r1: number, r2: number): number[] {
    const hidden = this.hiddenRows(tabName)
    const out: number[] = []
    for (let r = r1, i = 0; r <= r2; r++) {
      while (i < hidden.length && hidden[i][1] < r) i++
      if (i < hidden.length && r >= hidden[i][0]) r = hidden[i][1]
      else out.push(r)
    }
    return out
  }

  /** The different values of a table column, sorted, with how many there are before the limit. */
  columnValues(tabName: string, c: number, query: string, limit: number, r?: number): { total: number; values: ColumnValue[] } {
    const { t, table } = this.tableAt(tabName, c, r)
    const found = new Map<string, ColumnValue>()
    for (let i = table.r1 + 1; i <= table.r2; i++) {
      const { v, s } = this.cell(t, i, c)
      const cell: CellView = { v, ...(s?.numFmt && { s: { numFmt: s.numFmt } }) }
      const key = filterKey(cell)
      const had = found.get(key)
      if (had) had.count++
      else found.set(key, { key, cell, count: 1 })
    }
    const q = query.trim().toLowerCase()
    const values = [...found.values()].filter(x => !q || x.key.toLowerCase().includes(q)).sort((a, b) => compare(a.cell.v, b.cell.v))
    return { total: values.length, values: values.slice(0, limit) }
  }

  /** Totals of the visible cells of a selection. */
  stats(tabName: string, at: Rect): Stats {
    const t = this.tab(tabName)
    const x = this.clip(t, at)
    let [count, numbers, sum, min, max] = [0, 0, 0, Infinity, -Infinity]
    let [dates, first] = [false, true]
    let numFmt: string | undefined
    if (x) for (const r of this.visibleRows(tabName, x.r1, x.r2)) for (let c = x.c1; c <= x.c2; c++) {
      const v = this.hf.getCellValue({ sheet: t.id, row: r, col: c })
      if (v === null || v === '') continue
      count++
      if (typeof v !== 'number') continue
      numbers++; sum += v; min = Math.min(min, v); max = Math.max(max, v)
      const fmt = this.cell(t, r, c).s?.numFmt
      if (isDateFmt(fmt)) dates = true
      if (first) numFmt = fmt
      else if (numFmt !== fmt) numFmt = undefined
      first = false
    }
    return { count, numbers, ...(numbers && { ...(!dates && { sum }), min, max }), ...(numFmt && { numFmt }) }
  }

  format(tabName: string, range: string, patch: { [K in keyof Style]?: Style[K] | null }) {
    const t = this.tab(tabName)
    const x = this.parse(t, range)
    this.checkBounds(x)
    if (area(x) > MAX_FILL_CELLS) throw new Error('That range is too large to format at once.')
    const cache = new Map<Style | undefined, Style | undefined>()
    for (let r = x.r1; r <= x.r2; r++) {
      const row = (t.styles[r] ??= [])
      for (let c = x.c1; c <= x.c2; c++) {
        const old = row[c]
        if (!cache.has(old)) {
          const next = Object.fromEntries(Object.entries({ ...old, ...patch }).filter(([, v]) => v !== null && v !== undefined && v !== false)) as Style
          cache.set(old, Object.keys(next).length ? next : undefined)
        }
        row[c] = cache.get(old)
      }
    }
    this.touch(t, x)
  }

  setWidth(tabName: string, columns: string, px: number) {
    const t = this.tab(tabName)
    const x = this.parse(t, columns.includes(':') ? columns : `${columns}:${columns}`)
    this.checkBounds(x)
    for (let c = x.c1; c <= x.c2; c++) t.widths[c] = Math.round(Math.min(800, Math.max(30, px)))
  }

  setHeight(tabName: string, rows: string, px: number) {
    const t = this.tab(tabName)
    const x = this.parse(t, rows.includes(':') ? rows : `${rows}:${rows}`)
    this.checkBounds(x)
    for (let r = x.r1; r <= x.r2; r++) t.heights[r] = clampHeight(px)
  }

  insert(tabName: string, axis: 'rows' | 'columns', at: number, count: number) {
    const t = this.tab(tabName)
    const { rows, cols } = this.size(t)
    const isRow = axis === 'rows'
    const old = this.before.get(t.id) ?? []
    if ((isRow ? rows : cols) + count > (isRow ? MAX_ROWS : MAX_COLS)) throw new Error('The sheet would become too large.')
    const dims = this.hf.getSheetDimensions(t.id)
    if (isRow) {
      if (at < dims.height) this.hf.addRows(t.id, [at, count])
      if (at < t.styles.length) t.styles.splice(at, 0, ...Array.from({ length: count }, () => []))
      if (at < old.length) old.splice(at, 0, ...Array.from({ length: count }, () => []))
      t.heights = this.shiftSizes(t.heights, r => (r >= at ? r + count : r))
    } else {
      if (at < dims.width) this.hf.addColumns(t.id, [at, count])
      for (const row of t.styles) if (row && at < row.length) row.splice(at, 0, ...Array<undefined>(count).fill(undefined))
      for (const row of old) if (at < row.length) row.splice(at, 0, ...Array<null>(count).fill(null))
      t.widths = this.shiftSizes(t.widths, c => (c >= at ? c + count : c))
    }
    const move = (n: number) => (n >= at ? n + count : n)
    t.tables = t.tables.map(({ r1, r2, c1, c2, filters }) => (isRow ? { r1: move(r1), r2: move(r2), c1, c2, filters }
        : { r1, r2, c1: move(c1), c2: move(c2), filters: Object.fromEntries(Object.entries(filters).map(([c, f]) => [move(Number(c)), f])) }))
    this.touched = this.touched.map(x => (x.tab !== t.name ? x : isRow ? { ...x, r1: move(x.r1), r2: move(x.r2) } : { ...x, c1: move(x.c1), c2: move(x.c2) }))
    const wide = isRow ? LAST_ROW : LAST_COL
    const cell = <X extends Corner>(x: X): X => (isRow ? { ...x, r: move(x.r) } : { ...x, c: move(x.c) })
    this.moveCharts(t, x => { const [a, b] = isRow ? [x.r1, x.r2] : [x.c1, x.c2]; return b === wide ? [a && move(a), b] : [move(a), Math.min(wide, move(b))] }, isRow, cell)
    const last = { r: Math.max(rows - 1, 0), c: Math.max(cols - 1, 0) }
    this.touch(t, isRow ? { r1: at, r2: at + count - 1, c1: 0, c2: last.c } : { r1: 0, r2: last.r, c1: at, c2: at + count - 1 })
  }

  remove(tabName: string, axis: 'rows' | 'columns', at: number, count: number) {
    const t = this.tab(tabName)
    const isRow = axis === 'rows'
    const dims = this.hf.getSheetDimensions(t.id)
    const n = Math.min(count, (isRow ? dims.height : dims.width) - at)
    if (isRow) {
      if (n > 0) this.hf.removeRows(t.id, [at, n])
      t.styles.splice(at, count)
      this.before.get(t.id)?.splice(at, count)
      t.heights = this.shiftSizes(t.heights, r => (r < at ? r : r < at + count ? -1 : r - count))
    } else {
      if (n > 0) this.hf.removeColumns(t.id, [at, n])
      for (const row of t.styles) row?.splice(at, count)
      for (const row of this.before.get(t.id) ?? []) row.splice(at, count)
      t.widths = this.shiftSizes(t.widths, c => (c < at ? c : c < at + count ? -1 : c - count))
    }
    const end = at + count
    const clip = (a: number, b: number): [number, number] => [a < at ? a : Math.max(at, a - count), b < at ? b : b < end ? at - 1 : b - count]
    t.tables = t.tables.flatMap(({ r1, r2, c1, c2, filters }) => {
      const [a, b] = isRow ? clip(r1, r2) : clip(c1, c2)
      // Without its header, or without rows, it is no longer a table.
      if (isRow ? b <= a || (r1 >= at && r1 < end) : b < a) return []
      if (isRow) return [{ r1: a, r2: b, c1, c2, filters }]
      return [{ r1, r2, c1: a, c2: b, filters: Object.fromEntries(Object.entries(filters).flatMap(([k, f]) => { const c = Number(k); return c >= at && c < end ? [] : [[c < at ? c : c - count, f]] })) }]
    })
    const wide = isRow ? LAST_ROW : LAST_COL
    const near = (i: number, d: number): [number, number] => (i < at ? [i, d] : i < end ? [at, 0] : [i - count, d])
    const cell = <X extends Corner>(x: X): X => { const [i, d] = isRow ? near(x.r, x.dy) : near(x.c, x.dx); return isRow ? { ...x, r: i, dy: d } : { ...x, c: i, dx: d } }
    this.moveCharts(t, x => { const [a, b] = isRow ? [x.r1, x.r2] : [x.c1, x.c2]; const [p, q] = clip(a, b); return [p, b === wide ? b : q] }, isRow, cell)
    this.touched = this.touched.flatMap(x => {
      if (x.tab !== t.name) return [x]
      const [a, b] = isRow ? clip(x.r1, x.r2) : clip(x.c1, x.c2)
      return b < a ? [] : [isRow ? { ...x, r1: a, r2: b } : { ...x, c1: a, c2: b }]
    })
  }

  addTab(name: string) {
    this.checkTabName(name)
    this.hf.addSheet(name)
    this.tabs.push({ name, id: this.hf.getSheetId(name)!, styles: [], widths: {}, heights: {}, tables: [], charts: [] })
  }

  renameTab(name: string, next: string) {
    const t = this.tab(name)
    if (next.toLowerCase() !== name.toLowerCase()) this.checkTabName(next)
    this.hf.renameSheet(t.id, next)
    this.touched = this.touched.map(x => (x.tab === t.name ? { ...x, tab: next } : x))
    for (const x of this.tabs) for (const c of x.charts) for (const ref of c.refs) if (ref.tab === t.name) ref.tab = next
    t.name = next
  }

  deleteTab(name: string) {
    const t = this.tab(name)
    if (this.tabs.length === 1) throw new Error('A workbook needs at least one tab.')
    this.hf.removeSheet(t.id)
    this.tabs = this.tabs.filter(x => x !== t)
    this.touched = this.touched.filter(x => x.tab !== t.name)
    this.followCharts(ref => (ref.tab === t.name ? null : ref))
  }

  /** The charts of a tab. */
  chartsIn(tabName: string): Chart[] { return this.tab(tabName).charts }

  /** What the screen needs to draw the charts of a tab. */
  chartViews(tabName: string): ChartView[] {
    const { charts } = this.tab(tabName)
    const palette = readPalette(this.theme)
    this.hiddenNow = new Map()
    // A chart that cannot be read must not take the others off the screen.
    const look = (c: Chart): ChartView => { try { return readLook(c, (ref, vertical, every) => this.chartCells(ref, vertical, every), palette) } catch { return { id: c.id, at: c.at, name: String(c.id), ranges: [], type: 'chart', drawn: false } } }
    try { return charts.map(look) } finally { this.hiddenNow = undefined }
  }

  chart(tabName: string, id: number): Chart {
    const t = this.tab(tabName)
    const found = t.charts.find(c => c.id === id)
    if (!found) throw new Error(t.charts.length ? `There is no chart ${id} in ${t.name}. Charts: ${t.charts.map(c => c.id).join(', ')}.` : `There is no chart in ${t.name}.`)
    return found
  }

  /** Moves or resizes a chart. */
  placeChart(tabName: string, id: number, at: Partial<ChartAt>) {
    const c = this.chart(tabName, id)
    const next = { ...c.at, ...at }
    this.checkBounds({ r1: next.r, c1: next.c, r2: next.r, c2: next.c })
    const size = (px: number, least: number) => Math.round(Math.min(4000, Math.max(least, px)))
    c.at = { r: next.r, c: next.c, dx: Math.max(0, Math.round(next.dx)), dy: Math.max(0, Math.round(next.dy)), w: size(next.w, 120), h: size(next.h, 80) }
    delete c.anchor
  }

  removeChart(tabName: string, id: number) {
    const c = this.chart(tabName, id)
    const t = this.tab(tabName)
    t.charts = t.charts.filter(x => x !== c)
  }

  /** Makes a chart read other cells, given as pairs of an old range and a new one. */
  setChartRanges(tabName: string, id: number, ranges: Record<string, string>) {
    const c = this.chart(tabName, id)
    const read = (text: string) => this.chartRef(tabName, text)
    const swaps = Object.entries(ranges).map(([from, to]) => ({ from: writeRef(read(from)), to: read(to) }))
    const now = c.refs.map(writeRef)
    for (const { from } of swaps) if (!now.includes(from)) throw new Error(`Chart ${id} does not use ${from}. It uses ${[...new Set(now)].join(', ')}.`)
    c.refs = c.refs.map((ref, i) => structuredClone(swaps.find(x => x.from === now[i])?.to ?? ref))
  }

  private chartRef(tabName: string, text: string): ChartRef {
    const ref = readRef(text.includes('!') ? text : `'${this.tab(tabName).name.replaceAll("'", "''")}'!${text}`, this.tabs.map(t => t.name))
    if (!ref) throw new Error(`"${text}" is not a range that a chart can use. Use forms like B2:B20 or Sales!B2:B20.`)
    return ref
  }
  private chartWorld(tabName: string): Cells {
    const cells = (ref: ChartRef) => this.chartCells(ref, true, true).flat()
    return { ref: text => this.chartRef(tabName, text), points: ref => cells(ref).length, numeric: ref => typeof cells(ref).find(c => c.v !== null)?.v === 'number' }
  }

  /** Makes a chart and answers with its id. Without a place, it goes to the right of the data. */
  addChart(tabName: string, o: NewChart): number {
    const t = this.tab(tabName)
    if (this.tabs.reduce((n, x) => n + x.charts.length, 0) >= MAX_CHARTS) throw new Error(`A workbook can have ${MAX_CHARTS} charts.`)
    const { xml, refs } = createChart(o, this.chartWorld(tabName))
    const [w, h] = [Math.round(o.width ?? 560), Math.round(o.height ?? 320)]
    const x = o.at ? this.range(tabName, o.at) : undefined
    if (x) this.checkBounds(x)
    const id = this.nextChart++
    t.charts.push({ id, at: { ...(x ? { r: x.r1, c: x.c1 } : this.freePlace(t, w, h)), dx: 0, dy: 0, w, h }, refs, xml })
    return id
  }

  /** Changes only what is given. Answers with what the chart had and its new type cannot show. */
  editChart(tabName: string, id: number, changes: ChartEdit): string[] {
    const t = this.tab(tabName), before = structuredClone(this.chart(tabName, id))
    // A script can go on after an error, and nothing of a change that failed may stay.
    try { return this.changeChart(tabName, id, changes) } catch (e) { t.charts = t.charts.map(c => (c.id === id ? before : c)); throw e }
  }
  private changeChart(tabName: string, id: number, { ranges, at, width, height, ...o }: ChartEdit): string[] {
    const c = this.chart(tabName, id)
    if (ranges) this.setChartRanges(tabName, id, ranges)
    let lost: string[] = []
    if (Object.keys(o).length) {
      const next = editChart(c.xml, c.refs, o, this.chartWorld(tabName))
      ;({ lost } = next)
      c.xml = next.xml
      c.refs = next.refs
    }
    if (at || width || height) {
      const x = at ? this.range(tabName, at) : undefined
      this.placeChart(tabName, id, { ...(x && { r: x.r1, c: x.c1, dx: 0, dy: 0 }), ...(width && { w: width }), ...(height && { h: height }) })
    }
    return lost
  }

  /** Right of the data, below the charts that are already there. Rows and columns count as the narrower of here and Excel, so charts do not meet there either. */
  private freePlace(t: Tab, w: number, h: number): Pick<Corner, 'r' | 'c'> {
    const { rows, cols } = this.size(t)
    const [wide, tall] = [Math.ceil(w / 64), Math.ceil(h / 20)]
    const beside = cols + 1 + wide <= MAX_COLS
    const at = beside ? { r: 1, c: cols + 1 } : { r: rows + 1, c: 0 }
    const taken = t.charts.map(({ at: a }) => ({ r1: a.r, c1: a.c, r2: a.r + Math.ceil((a.dy + a.h) / 20), c2: a.c + Math.ceil((a.dx + a.w) / 64) })).sort((a, b) => a.r1 - b.r1)
    for (const x of taken) if (x.r1 <= at.r + tall && x.r2 >= at.r && x.c1 <= at.c + wide && x.c2 >= at.c) at.r = x.r2 + 2
    return at
  }

  /** What charts lost along the way, for the list of what changed. */
  takeChartNotes(): string[] { return this.chartNotes.splice(0) }

  /** When a table gets more rows, so do the ranges that went from its first row of data to its last. */
  private growCharts(tab: string, old: Rect, r2: number) {
    for (const t of this.tabs) for (const c of t.charts) for (const ref of c.refs) if (ref.tab === tab) {
      for (const x of ref.areas) if (x.r1 === old.r1 + 1 && x.r2 === old.r2 && x.c1 >= old.c1 && x.c2 <= old.c2) x.r2 = r2
    }
  }

  /** Rows or columns moved: so do the ranges that read this tab, and the charts on it. */
  private moveCharts(t: Tab, span: (x: Rect) => [number, number], isRow: boolean, cell: <X extends Corner>(x: X) => X) {
    for (const c of t.charts) {
      c.at = cell(c.at)
      if (c.anchor) c.anchor = { ...c.anchor, from: cell(c.anchor.from), to: cell(c.anchor.to) }
    }
    this.followCharts(ref => {
      if (ref.tab !== t.name) return ref
      const areas = ref.areas.flatMap(x => { const [a, b] = span(x); return b < a ? [] : [isRow ? { ...x, r1: a, r2: b } : { ...x, c1: a, c2: b }] })
      return areas.length ? { ...ref, areas } : null
    })
  }

  /** Gives every range its new place, and takes out of the charts what read cells that are gone. */
  private followCharts(move: (ref: ChartRef) => ChartRef | null) {
    for (const t of this.tabs) t.charts = t.charts.flatMap(c => {
      const next = c.refs.map(move)
      const dead = new Set(next.flatMap((x, i) => (x ? [] : [i])))
      if (!dead.size) { c.refs = next as ChartRef[]; return [c] }
      const name = chartName(c)
      const left = dropRefs(c.xml, next.map((x, i) => x ?? c.refs[i]), dead)
      if (!left) { this.chartNotes.push(`Removed the chart "${name}" from ${t.name}, because its data was deleted`); return [] }
      if (left.lost) this.chartNotes.push(`Removed ${left.lost} series from the chart "${name}" in ${t.name}, because the data was deleted`)
      return [{ ...c, xml: left.xml, refs: left.refs }]
    })
  }

  /** The cells of a chart range as levels of points. Points that a filter hides are left out. */
  chartCells({ tab, areas }: ChartRef, vertical: boolean, all = false): CellView[][] {
    const t = this.tab(tab)
    const out: CellView[][] = []
    for (const area of areas) {
      const x = this.clip(t, area)
      if (!x) continue
      const rows = all ? Array.from({ length: x.r2 - x.r1 + 1 }, (_, i) => x.r1 + i) : this.visibleRows(tab, x.r1, x.r2)
      if (vertical) for (let c = x.c1; c <= x.c2; c++) { const level = (out[c - x.c1] ??= []); for (const r of rows) level.push(this.cell(t, r, c)) }
      else for (const [i, r] of rows.entries()) { const level = (out[i] ??= []); for (let c = x.c1; c <= x.c2; c++) level.push(this.cell(t, r, c)) }
    }
    return out
  }

  private checkTabName(name: string) {
    if (!name.trim() || name.length > 31 || /[\\/?*[\]:]/.test(name)) throw new Error('Tab names need 1 to 31 characters, without \\ / ? * [ ] :')
    if (this.tabs.some(t => t.name.toLowerCase() === name.toLowerCase())) throw new Error(`There is already a tab named "${name}".`)
  }

  private tab(name: string): Tab {
    const t = this.tabs.find(x => x.name.toLowerCase() === name.toLowerCase())
    if (!t) throw new Error(`There is no tab named "${name}". Tabs: ${this.tabs.map(x => x.name).join(', ')}.`)
    return t
  }

  private size(t: Tab) {
    const d = this.hf.getSheetDimensions(t.id)
    return { rows: Math.max(d.height, t.styles.length), cols: Math.max(d.width, t.styles.reduce((m, r) => Math.max(m, r?.length ?? 0), 0)) }
  }

  private parse(t: Tab, text: string): Rect { return parseRange(text, this.size(t)) }

  private clip(t: Tab, x: Rect): Rect | null {
    const { rows, cols } = this.size(t)
    const y = { ...x, r2: Math.min(x.r2, rows - 1), c2: Math.min(x.c2, cols - 1) }
    return y.r2 < y.r1 || y.c2 < y.c1 ? null : y
  }

  private checkBounds(x: Rect) {
    if (x.r2 >= MAX_ROWS || x.c2 >= MAX_COLS) throw new Error(`A tab can have at most ${MAX_ROWS} rows and ${MAX_COLS} columns.`)
  }

  private hfRange(t: Tab, x: Rect) {
    return { start: { sheet: t.id, row: x.r1, col: x.c1 }, end: { sheet: t.id, row: x.r2, col: x.c2 } }
  }

  private write(t: Tab, x: Rect, block: RawCellContent[][]) {
    this.hf.setCellContents({ sheet: t.id, row: x.r1, col: x.c1 }, block)
  }

  private cell(t: Tab, r: number, c: number): CellView {
    const at = { sheet: t.id, row: r, col: c }
    const value = this.hf.getCellValue(at)
    const f = this.hf.getCellFormula(at)
    let s = t.styles[r]?.[c]
    const out: CellView = { v: value instanceof DetailedCellError ? value.value : ((value ?? null) as Raw) }
    if (f) out.f = f
    if (value instanceof DetailedCellError) out.e = true
    if (f && typeof value === 'number' && !s?.numFmt) {
      const type = this.hf.getCellValueDetailedType(at)
      if (type === 'NUMBER_DATE') s = { ...s, numFmt: 'yyyy-mm-dd' }
      else if (type === 'NUMBER_DATETIME') s = { ...s, numFmt: 'yyyy-mm-dd hh:mm' }
      else if (type === 'NUMBER_PERCENT') s = { ...s, numFmt: '0.##%' }
    }
    if (s) out.s = s
    return out
  }

  /** Text such as "2026-01-31" or "10%" becomes a number plus a number format, as in Excel. */
  private normalise(t: Tab, r: number, c: number) {
    const at = { sheet: t.id, row: r, col: c }
    const raw = this.hf.getCellSerialized(at)
    if (typeof raw !== 'string' || raw.startsWith('=') || raw.startsWith("'")) return
    const value = this.hf.getCellValue(at)
    if (typeof value !== 'number') return
    const type = this.hf.getCellValueDetailedType(at)
    const numFmt = type === 'NUMBER_DATE' ? (raw.includes('/') ? 'dd/mm/yyyy' : 'yyyy-mm-dd')
      : type === 'NUMBER_DATETIME' ? 'yyyy-mm-dd hh:mm'
      : type === 'NUMBER_TIME' ? 'hh:mm'
      : type === 'NUMBER_PERCENT' ? (/[.]/.test(raw) ? '0.00%' : '0%')
      : type === 'NUMBER_CURRENCY' ? '"$"#,##0.00' : undefined
    this.hf.setCellContents(at, value)
    const row = (t.styles[r] ??= [])
    if (numFmt && !row[c]?.numFmt) row[c] = { ...row[c], numFmt }
  }

  private errorsIn(t: Tab, x: Rect): string[] {
    const out: string[] = []
    for (let r = x.r1; r <= x.r2 && out.length < 20; r++) for (let c = x.c1; c <= x.c2; c++) {
      const v = this.cell(t, r, c)
      if (v.e) out.push(`${cellName(r, c)} ${v.v} (${v.f})`)
    }
    return out
  }

  private touch(t: Tab, x: Rect) {
    const last = this.touched.at(-1)
    // Cell-by-cell loops would otherwise record thousands of single cells.
    if (last?.tab === t.name && join(last, x)) return
    this.touched.push({ tab: t.name, r1: x.r1, c1: x.c1, r2: x.r2, c2: x.c2 })
  }

  private shiftSizes(sizes: Record<number, number>, move: (i: number) => number) {
    const out: Record<number, number> = {}
    for (const [i, px] of Object.entries(sizes)) { const n = move(Number(i)); if (n >= 0) out[n] = px }
    return out
  }
}
