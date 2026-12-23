import { DetailedCellError, HyperFormula, type RawCellContent, type SimpleCellAddress, type SimpleCellRange } from 'hyperformula'
import { cellName, colName, parseRange } from '../shared/a1.ts'
import { display, isDateFmt } from '../shared/format.ts'
import type { CellView, Change, ColumnValue, Filter, Raw, Rect, Snapshot, Stats, Style, TabInfo, Table } from '../shared/types.ts'

export const MAX_ROWS = 200_000
export const MAX_COLS = 1_000
const MAX_FILL_CELLS = 1_000_000

const HF_CONFIG = {
  licenseKey: 'gpl-v3',
  maxRows: MAX_ROWS,
  maxColumns: MAX_COLS,
  undoLimit: 0,
  dateFormats: ['YYYY-MM-DD', 'DD/MM/YYYY'],
}

interface Tab { name: string; id: number; styles: (Style | undefined)[][]; widths: Record<number, number>; table?: Table }

const plain = (x: unknown): Raw => (x instanceof DetailedCellError ? x.value : ((x ?? null) as Raw))
const area = (x: Rect) => (x.r2 - x.r1 + 1) * (x.c2 - x.c1 + 1)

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

/** A workbook in memory. HyperFormula owns cell contents; styles and widths live beside it. */
export class Workbook {
  private hf: HyperFormula
  private tabs: Tab[]
  private touched: Change[] = []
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
      table: structuredClone(t.table),
    }))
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
        ...(t.table && { table: structuredClone(t.table) }),
      })),
      styles,
    }
  }

  tabInfo(): TabInfo[] {
    return this.tabs.map(t => ({ name: t.name, ...this.size(t), widths: { ...t.widths }, ...(t.table && { table: structuredClone(t.table) }) }))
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
    if (area(at) > 1) {
      const x = this.clip(t, at)
      if (!x || x.r2 === x.r1) throw new Error(NO_LIST)
      return x
    }
    const filled = (r: number, c: number) => { const v = this.hf.getCellValue({ sheet: t.id, row: r, col: c }); return v !== null && v !== '' }
    const row = (r: number) => { for (let c = x.c1; c <= x.c2; c++) if (filled(r, c)) return true; return false }
    const col = (c: number) => { for (let r = x.r1; r <= x.r2; r++) if (filled(r, c)) return true; return false }
    const x = { ...at }
    if (x.r1 >= rows || x.c1 >= cols) throw new Error(NO_LIST)
    for (let grew = true; grew;) {
      grew = false
      while (x.r1 > 0 && row(x.r1 - 1)) { x.r1--; grew = true }
      while (x.r2 < rows - 1 && row(x.r2 + 1)) { x.r2++; grew = true }
      while (x.c1 > 0 && col(x.c1 - 1)) { x.c1--; grew = true }
      while (x.c2 < cols - 1 && col(x.c2 + 1)) { x.c2++; grew = true }
    }
    // The cell itself may be empty, beside the list.
    while (x.r1 < x.r2 && !row(x.r1)) x.r1++
    while (x.r2 > x.r1 && !row(x.r2)) x.r2--
    while (x.c1 < x.c2 && !col(x.c1)) x.c1++
    while (x.c2 > x.c1 && !col(x.c2)) x.c2--
    const count = (r: number) => { let n = 0; for (let c = x.c1; c <= x.c2; c++) if (filled(r, c)) n++; return n }
    while (x.c2 > x.c1 && x.r2 > x.r1 && count(x.r1) === 1) x.r1++
    // A total adds up its own column. When the row above does it too, it is a column of formulas.
    const adds = (r: number, c: number) => {
      const m = /([A-Z]+)\$?\d+:\$?([A-Z]+)\$?\d+/i.exec(this.hf.getCellFormula({ sheet: t.id, row: r, col: c }) ?? '')
      return !!m && m[1].toUpperCase() === colName(c) && m[2].toUpperCase() === colName(c)
    }
    for (let c = x.c1; c <= x.c2 && x.r2 - x.r1 > 1; c++) if (adds(x.r2, c) && !adds(x.r2 - 1, c)) { x.r2--; break }
    if (x.r2 === x.r1) throw new Error(NO_LIST)
    return x
  }

  /** Makes a range the table of its tab, in place of any other, or takes it away. Cells do not change. */
  setTable(tabName: string, at: Rect | null) {
    const t = this.tab(tabName)
    if (!at) { t.table = undefined; return }
    const x = this.clip(t, at)
    if (!x || x.r2 === x.r1) throw new Error(NO_LIST)
    const filters = Object.fromEntries(Object.entries(t.table?.filters ?? {}).filter(([c]) => Number(c) >= x.c1 && Number(c) <= x.c2))
    t.table = { r1: x.r1, c1: x.c1, r2: x.r2, c2: x.c2, filters }
  }

  /** Rows typed or pasted right below the table join it, unless the first one looks like a total. */
  growTable(tabName: string, x: Rect) {
    const t = this.tab(tabName)
    const { table } = t
    if (!table || x.r1 <= table.r1 || x.r1 > table.r2 + 1 || x.r2 <= table.r2 || x.c1 < table.c1 || x.c2 > table.c2) return
    for (let c = table.c1; c <= table.c2; c++) {
      const { v, f } = this.cell(t, table.r2 + 1, c)
      if (f || (typeof v === 'string' && /^\s*((sub|grand )?total|soma\b|итого|всего|合计|合計)/i.test(v))) return
    }
    table.r2 = x.r2
  }

  private tableAt(tabName: string, c?: number): { t: Tab; table: Table } {
    const t = this.tab(tabName)
    if (!t.table) throw new Error(`There is no table in ${t.name}.`)
    if (c !== undefined && (c < t.table.c1 || c > t.table.c2)) throw new Error(`Column ${colName(c)} is outside the table.`)
    return { t, table: t.table }
  }

  sortTable(tabName: string, c: number, descending: boolean): Rect {
    const { table: { r1, c1, r2, c2 } } = this.tableAt(tabName, c)
    this.sort(tabName, `${cellName(r1 + 1, c1)}:${cellName(r2, c2)}`, [{ column: colName(c), descending }])
    return { r1: r1 + 1, c1, r2, c2 }
  }

  setFilter(tabName: string, c: number, filter: Filter | null) {
    const { table } = this.tableAt(tabName, c)
    if (filter && (filter.keep || filter.values.length)) table.filters[c] = { keep: filter.keep, values: [...new Set(filter.values)] }
    else delete table.filters[c]
  }

  /** Rows the filters leave out now, as first and last of each run. */
  hiddenRows(tabName: string): [number, number][] {
    const t = this.tab(tabName)
    const out: [number, number][] = []
    if (!t.table) return out
    const filters = Object.entries(t.table.filters).map(([c, f]) => ({ c: Number(c), keep: f.keep, values: new Set(f.values) }))
    if (!filters.length) return out
    for (let r = t.table.r1 + 1; r <= t.table.r2; r++) {
      if (filters.every(f => f.values.has(filterKey(this.cell(t, r, f.c))) === f.keep)) continue
      const last = out.at(-1)
      if (last?.[1] === r - 1) last[1] = r
      else out.push([r, r])
    }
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
  columnValues(tabName: string, c: number, query: string, limit: number): { total: number; values: ColumnValue[] } {
    const { t, table } = this.tableAt(tabName, c)
    const found = new Map<string, ColumnValue>()
    for (let r = table.r1 + 1; r <= table.r2; r++) {
      const { v, s } = this.cell(t, r, c)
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
    } else {
      if (at < dims.width) this.hf.addColumns(t.id, [at, count])
      for (const row of t.styles) if (row && at < row.length) row.splice(at, 0, ...Array<undefined>(count).fill(undefined))
      for (const row of old) if (at < row.length) row.splice(at, 0, ...Array<null>(count).fill(null))
      t.widths = this.shiftWidths(t.widths, c => (c >= at ? c + count : c))
    }
    const move = (n: number) => (n >= at ? n + count : n)
    if (t.table) {
      const { r1, r2, c1, c2, filters } = t.table
      t.table = isRow ? { r1: move(r1), r2: move(r2), c1, c2, filters }
        : { r1, r2, c1: move(c1), c2: move(c2), filters: Object.fromEntries(Object.entries(filters).map(([c, f]) => [move(Number(c)), f])) }
    }
    this.touched = this.touched.map(x => (x.tab !== t.name ? x : isRow ? { ...x, r1: move(x.r1), r2: move(x.r2) } : { ...x, c1: move(x.c1), c2: move(x.c2) }))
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
    } else {
      if (n > 0) this.hf.removeColumns(t.id, [at, n])
      for (const row of t.styles) row?.splice(at, count)
      for (const row of this.before.get(t.id) ?? []) row.splice(at, count)
      t.widths = this.shiftWidths(t.widths, c => (c < at ? c : c < at + count ? -1 : c - count))
    }
    const end = at + count
    const clip = (a: number, b: number): [number, number] => [a < at ? a : Math.max(at, a - count), b < at ? b : b < end ? at - 1 : b - count]
    if (t.table) {
      const { r1, r2, c1, c2, filters } = t.table
      const [a, b] = isRow ? clip(r1, r2) : clip(c1, c2)
      // Without its header, or without rows, it is no longer a table.
      if (isRow ? b <= a || (r1 >= at && r1 < end) : b < a) t.table = undefined
      else if (isRow) t.table = { r1: a, r2: b, c1, c2, filters }
      else t.table = { r1, r2, c1: a, c2: b, filters: Object.fromEntries(Object.entries(filters).flatMap(([k, f]) => { const c = Number(k); return c >= at && c < end ? [] : [[c < at ? c : c - count, f]] })) }
    }
    this.touched = this.touched.flatMap(x => {
      if (x.tab !== t.name) return [x]
      const [a, b] = isRow ? clip(x.r1, x.r2) : clip(x.c1, x.c2)
      return b < a ? [] : [isRow ? { ...x, r1: a, r2: b } : { ...x, c1: a, c2: b }]
    })
  }

  addTab(name: string) {
    this.checkTabName(name)
    this.hf.addSheet(name)
    this.tabs.push({ name, id: this.hf.getSheetId(name)!, styles: [], widths: {} })
  }

  renameTab(name: string, next: string) {
    const t = this.tab(name)
    if (next.toLowerCase() !== name.toLowerCase()) this.checkTabName(next)
    this.hf.renameSheet(t.id, next)
    this.touched = this.touched.map(x => (x.tab === t.name ? { ...x, tab: next } : x))
    t.name = next
  }

  deleteTab(name: string) {
    const t = this.tab(name)
    if (this.tabs.length === 1) throw new Error('A workbook needs at least one tab.')
    this.hf.removeSheet(t.id)
    this.tabs = this.tabs.filter(x => x !== t)
    this.touched = this.touched.filter(x => x.tab !== t.name)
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

  private shiftWidths(w: Record<number, number>, move: (c: number) => number) {
    const out: Record<number, number> = {}
    for (const [c, px] of Object.entries(w)) { const n = move(Number(c)); if (n >= 0) out[n] = px }
    return out
  }
}
