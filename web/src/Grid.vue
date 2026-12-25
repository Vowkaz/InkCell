<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, useTemplateRef, watch } from 'vue'
import { cellName, colName, rectName } from '../../shared/a1.ts'
import { splitDelimited } from '../../shared/delimited.ts'
import { display, editable, typedNumber } from '../../shared/format.ts'
import type { CellView, Change, ChartAt, ChartView, Person, Rect, TabInfo } from '../../shared/types.ts'
import { api } from './api.ts'
import ChartLayer from './ChartLayer.vue'
import { copyText } from './clipboard.ts'
import { personName, t } from './lang.ts'
import { rowMap, rowTops } from './rows.ts'
import { darkFill, darkText } from './shade.ts'
import TableMenu from './TableMenu.vue'
import { dark } from './theme.ts'

const props = defineProps<{ book: number; tab: TabInfo; version: number; changes: Change[]; locked: boolean; readonly: boolean; people: Person[] }>()
const emit = defineEmits<{ select: [Rect]; error: [string] }>()

const ROW = 28, LOWEST = 21, NARROWEST = 30, WIDTH = 110, WIDEST = 260, CR = 100, CC = 40
const scroller = useTemplateRef('scroller')
const editor = useTemplateRef<HTMLInputElement[]>('editor')
const view = reactive({ top: 0, left: 0, w: 1200, h: 800 })
const anchor = reactive({ r: 0, c: 0 })
const focus = reactive({ r: 0, c: 0 })
const editing = ref<{ r: number; c: number; text: string; was: string } | null>(null)
const chunks = reactive(new Map<string, { version: number; cells: CellView[][]; needs: number[] }>())
const loading = new Set<string>()

const charts = ref<ChartView[]>([])
/** The sheet goes on under the charts, which can be past the last cell. */
const rows = computed(() => Math.max(100, props.tab.rows + 30, ...charts.value.map(x => x.at.r + Math.ceil(x.at.h / LOWEST) + 5)))
const cols = computed(() => Math.max(26, props.tab.cols + 5, ...charts.value.map(x => x.at.c + Math.ceil(x.at.w / NARROWEST) + 3)))
/** On a narrow screen the first column stays in place while the others scroll, because it usually has the names. */
const small = matchMedia('(max-width: 860px)')
const pinned = ref(small.matches)
const HEAD = computed(() => (pinned.value ? 40 : 56))
/** The room each column needs so that no number is cut. A cut number reads as another number. */
const needs = computed(() => {
  const out: number[] = []
  for (const [key, { needs }] of chunks) { const from = Number(key.split(':')[1]) * CC; needs.forEach((w, i) => { out[from + i] = Math.max(out[from + i] ?? 0, w) }) }
  return out
})
/** The columns or rows whose border is being dragged, or was just dropped and is not saved yet. */
const sizing = ref<{ axis: 'rows' | 'columns'; from: number; to: number; px: number; saving?: boolean } | null>(null)
const sized = (axis: 'rows' | 'columns', i: number) => { const s = sizing.value; return s?.axis === axis && i >= s.from && i <= s.to ? s.px : undefined }
/** Left edge of every column, plus the total width. */
const lefts = computed(() => {
  const out = [HEAD.value]
  for (let c = 0; c < cols.value; c++) {
    const w = Math.max(sized('columns', c) ?? props.tab.widths[c] ?? WIDTH, needs.value[c] ?? 0)
    out.push(out[c] + (pinned.value && c === 0 ? Math.min(w, Math.max(96, Math.round(view.w * .38))) : w))
  }
  return out
})
/** Where the scrolling part starts. */
const edge = computed(() => (pinned.value ? lefts.value[1] : HEAD.value))
const width = (c: number) => lefts.value[c + 1] - lefts.value[c]
const total = computed(() => lefts.value[cols.value])
/** Filters hide rows, so a row and its place on the screen can differ. */
const map = computed(() => rowMap(props.tab.hidden ?? []))
const places = computed(() => rows.value - map.value.count)
const heights = computed(() => {
  const s = sizing.value
  if (s?.axis !== 'rows') return props.tab.heights ?? {}
  const out = { ...props.tab.heights }
  for (let r = s.from; r <= s.to; r++) out[r] = s.px
  return out
})
const height = (r: number) => heights.value[r] ?? ROW
const tops = computed(() => rowTops(map.value, heights.value, ROW))
const topOf = (r: number) => tops.value.top(map.value.of(r))
const shownRows = computed(() => {
  const a = Math.max(0, tops.value.at(view.top) - 5)
  const b = Math.min(places.value - 1, tops.value.at(view.top + view.h) + 6)
  return Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => map.value.at(a + i))
})
const shownCols = computed(() => {
  const out: number[] = []
  for (let c = 0; c < cols.value; c++) if ((pinned.value && c === 0) || lefts.value[c + 1] > view.left && lefts.value[c] < view.left + view.w) out.push(c)
  return out
})
const tables = computed(() => props.tab.tables ?? [])
const tableAt = (r: number, c: number) => tables.value.find(x => r >= x.r1 && r <= x.r2 && c >= x.c1 && c <= x.c2)
/** Once the header of a table scrolls away, a copy of it stays under the column letters while there are rows of the table below. Tables side by side share it when their headers are on the same row. */
const frozen = computed(() => {
  const under = tables.value.filter(x => view.top > topOf(x.r1) && view.top < topOf(x.r2 + 1) - height(x.r1))
  if (!under.length) return null
  const r = Math.max(...under.map(x => x.r1))
  return { r, cols: shownCols.value.filter(c => under.some(x => x.r1 === r && c >= x.c1 && c <= x.c2)) }
})
const sel = computed<Rect>(() => ({ r1: Math.min(anchor.r, focus.r), c1: Math.min(anchor.c, focus.c), r2: Math.max(anchor.r, focus.r), c2: Math.max(anchor.c, focus.c) }))
/** The table that holds the whole selection. */
const table = computed(() => { const x = tableAt(sel.value.r1, sel.value.c1); return x && sel.value.r2 <= x.r2 && sel.value.c2 <= x.c2 ? x : undefined })

const EMPTY: CellView = { v: null }
function cell(r: number, c: number): CellView {
  if (r >= props.tab.rows || c >= props.tab.cols) return EMPTY
  const a = Math.floor(r / CR), b = Math.floor(c / CC)
  return chunks.get(`${a}:${b}`)?.cells[r - a * CR]?.[c - b * CC] ?? EMPTY
}

const query = (x: Rect) => `/books/${props.book}/cells?${new URLSearchParams({ tab: props.tab.name, r1: `${x.r1}`, c1: `${x.c1}`, r2: `${x.r2}`, c2: `${x.c2}` })}`
const pen = document.createElement('canvas').getContext('2d')!
const font = document.fonts.load('700 14px "Archivo Variable"').catch(() => [])
function measureNumbers(cells: CellView[][]): number[] {
  const out: number[] = []
  const family = getComputedStyle(document.body).fontFamily
  for (const row of cells) row.forEach((v, c) => {
    if (typeof v.v !== 'number') return
    pen.font = `${v.s?.bold ? 700 : 400} 14px ${family}`
    // The cells use tabular digits, which are all as wide as a zero.
    out[c] = Math.min(WIDEST, Math.max(out[c] ?? 0, Math.ceil(pen.measureText(display(v, lang).replace(/\d/g, '0')).width) + 20))
  })
  return out
}
async function fetchChunk(key: string, a: number, b: number) {
  const tab = props.tab.name
  loading.add(key)
  let ok = true
  try {
    const got = await api<{ version: number; cells: CellView[][] }>('GET', query({ r1: a * CR, c1: b * CC, r2: Math.min(a * CR + CR, props.tab.rows) - 1, c2: Math.min(b * CC + CC, props.tab.cols) - 1 }))
    await font
    if (tab === props.tab.name) chunks.set(key, { ...got, needs: measureNumbers(got.cells) })
  } catch (e) {
    // The tab can be renamed or shrink while Claude works; the next version brings the right one.
    ok = false
    if (!props.locked) emit('error', (e as Error).message)
  }
  loading.delete(key)
  if (ok) load()
}
function load() {
  const rs = shownRows.value.filter(r => r < props.tab.rows)
  if (frozen.value) rs.unshift(frozen.value.r)
  const cs = shownCols.value.filter(c => c < props.tab.cols)
  if (!rs.length || !cs.length) return
  // Rows on the screen can be far apart in the sheet, so only the blocks that have one are needed.
  for (const a of new Set(rs.map(r => Math.floor(r / CR)))) for (let b = Math.floor(cs[0] / CC); b <= Math.floor(cs.at(-1)! / CC); b++) {
    const key = `${a}:${b}`
    if (!loading.has(key) && (chunks.get(key)?.version ?? 0) < props.version) void fetchChunk(key, a, b)
  }
}
watch([() => props.version, () => props.tab.name], async ([version, tab], old) => {
  if (tab !== old?.[1] || !props.tab.charts) charts.value = []
  if (!props.tab.charts) return
  try {
    const got = await api<{ version: number; charts: ChartView[] }>('GET', `/books/${props.book}/charts?${new URLSearchParams({ tab })}`)
    if (tab === props.tab.name && version === props.version) charts.value = got.charts
  } catch (e) {
    if (tab !== props.tab.name || version !== props.version) return
    // Lets go of a chart that waits for its new place.
    charts.value = [...charts.value]
    if (!props.locked) emit('error', (e as Error).message)
  }
}, { immediate: true })
const chartPlace = ({ r, c, dx, dy }: ChartAt) => { const i = Math.min(c, cols.value - 1); return { x: lefts.value[i] + Math.min(dx, width(i)), y: topOf(r) + ROW + Math.min(dy, height(r)) } }
function chartFind(x: number, y: number) {
  const across = Math.max(x, HEAD.value), below = Math.max(y - ROW, 0)
  const after = lefts.value.findIndex(l => l > across)
  const c = after < 0 ? cols.value - 1 : Math.max(0, after - 1), place = tops.value.at(below)
  return { r: map.value.at(place), c, dx: Math.round(across - lefts.value[c]), dy: Math.round(below - tops.value.top(place)) }
}
watch(() => props.version, () => { if (sizing.value?.saving) sizing.value = null })
watch(() => props.tab.name, () => { chunks.clear(); grip = null; sizing.value = null; editing.value = null; menu.value = null; pick(0, 0) })
watch(map, m => { if (!m.shows(anchor.r) || !m.shows(focus.r)) pick(m.at(m.of(anchor.r)), anchor.c) })
watch([shownRows, shownCols, () => props.version, () => props.tab.name], load, { immediate: true, flush: 'post' })
watch(sel, x => emit('select', x), { immediate: true })
watch(() => props.locked || props.readonly, on => { if (on) { editing.value = null; menu.value = null } })

/** Where the others are in this tab. What they selected can be past the end of the sheet here, or hidden by a filter. */
const others = computed(() => props.people.flatMap(p => {
  if (p.at?.tab !== props.tab.name) return []
  const x = p.at.range
  if (x.r1 >= rows.value || x.c1 >= cols.value) return []
  const top = topOf(x.r1), left = lefts.value[x.c1]
  const height = topOf(Math.min(x.r2, rows.value - 1) + 1) - top, width = lefts.value[Math.min(x.c2, cols.value - 1) + 1] - left
  return height > 0 ? [{ n: p.n, name: personName(p), low: top === 0, style: { transform: `translate(${left}px, ${top + ROW}px)`, width: `${width}px`, height: `${height}px` } }] : []
}))

const light = (hex: string) => { const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)); return r * .299 + g * .587 + b * .114 }
const here = computed(() => props.changes.filter(x => x.tab === props.tab.name && x.chart === undefined))
const newCharts = computed(() => props.changes.flatMap(x => (x.tab === props.tab.name && x.chart !== undefined ? [x.chart] : [])))
const changed = (r: number, c: number) => here.value.some(x => r >= x.r1 && r <= x.r2 && c >= x.c1 && c <= x.c2)
const inside = (r: number, c: number) => { const x = sel.value; return r >= x.r1 && r <= x.r2 && c >= x.c1 && c <= x.c2 }
const single = computed(() => sel.value.r1 === sel.value.r2 && sel.value.c1 === sel.value.c2)

const isHead = (r: number, c: number) => tableAt(r, c)?.r1 === r
const banded = (r: number, c: number) => { const x = tableAt(r, c); return !!x && (map.value.of(r) - map.value.of(x.r1)) % 2 === 0 }
const filteredBy = (r: number, c: number) => !!tableAt(r, c)?.filters[c]
const pin = (c: number) => pinned.value && c === 0
const place = (c: number): Record<string, string> => ({ width: `${width(c)}px`, ...(!pin(c) && { left: `${lefts.value[c]}px` }) })
/** A row of the standard height has room for one line only. */
const wraps = (r: number, v: CellView) => !!v.s?.wrap && typeof v.v === 'string' && height(r) > ROW
function look(r: number, c: number) {
  const v = cell(r, c), s = v.s ?? {}
  const mark = changed(r, c), pickd = inside(r, c) && !single.value
  const style: Record<string, string> = place(c)
  if (s.bold) style.fontWeight = '700'
  if (s.italic) style.fontStyle = 'italic'
  if (s.align) style.textAlign = s.align
  if (wraps(r, v)) style.whiteSpace = 'pre-wrap'
  if (!mark && !pickd) {
    if (dark.value) {
      const fill = s.bg && darkFill(s.bg)
      if (fill) style.backgroundColor = fill
      if (s.color && !v.e) style.color = darkText(s.color, fill)
    } else if (s.bg) { style.backgroundColor = s.bg; style.color = s.color ?? (light(s.bg) > 140 ? '#191a2c' : '#ffffff') }
    // A pale text colour with no fill would vanish on the white sheet.
    else if (s.color && !v.e && light(s.color) < 200) style.color = s.color
  }
  return { style, class: { pin: pin(c), th: isHead(r, c), band: !isHead(r, c) && banded(r, c), num: typeof v.v === 'number' && !s.align, err: v.e, changed: mark, in: pickd, active: r === anchor.r && c === anchor.c } }
}
/** Text runs over empty cells to its right, as in other spreadsheets. Returns the room it has, or 0 if it needs none. */
function spill(r: number, c: number): number {
  const v = cell(r, c)
  if ((pin(c) && view.left > 0) || isHead(r, c) || typeof v.v !== 'string' || v.v.length < 8 || wraps(r, v) || (v.s?.align && v.s.align !== 'left')) return 0
  let end = c + 1
  while (end < cols.value && end < c + 12 && cell(r, end).v === null) end++
  return end > c + 1 ? lefts.value[end] - lefts.value[c] : 0
}
const lang = navigator.language
const shown = (r: number, c: number) => display(cell(r, c), lang)

function pick(r: number, c: number, extend = false) {
  focus.r = Math.min(Math.max(r, 0), rows.value - 1); focus.c = Math.min(Math.max(c, 0), cols.value - 1)
  if (!extend) { anchor.r = focus.r; anchor.c = focus.c }
}
function reveal(r: number, c: number) {
  const el = scroller.value
  if (!el || c >= cols.value) return
  const y = topOf(r), x = lefts.value[c]
  // The header that stays in place covers the rows below it.
  const top = y - Math.max(0, ...tables.value.filter(x => r > x.r1 && r <= x.r2).map(x => height(x.r1)))
  const bottom = y + height(r) + ROW
  if (top < el.scrollTop) el.scrollTop = top
  else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = Math.min(top, bottom - el.clientHeight)
  if (pin(c)) return
  if (x - edge.value < el.scrollLeft) el.scrollLeft = x - edge.value
  else if (lefts.value[c + 1] > el.scrollLeft + el.clientWidth) el.scrollLeft = lefts.value[c + 1] - el.clientWidth
}

let dragging = false
function down(e: PointerEvent, r: number, c: number) {
  if (e.button !== 0) return
  dragging = e.pointerType === 'mouse'
  pick(r, c, e.shiftKey)
}
const over = (r: number, c: number) => { if (dragging) pick(r, c, true) }
const up = () => { dragging = false }
const usedRow = () => Math.max(map.value.at(map.value.of(props.tab.rows) - 1), 0)
/** The row some places below or above another. */
const step = (r: number, by: number) => map.value.at(Math.min(Math.max(map.value.of(r) + by, 0), places.value - 1))
const usedCol = () => Math.max(props.tab.cols - 1, 0)
function pickCol(c: number, extend: boolean) { if (!extend) { anchor.r = 0; anchor.c = c } focus.r = usedRow(); focus.c = c }
function pickRow(r: number, extend: boolean) { if (!extend) { anchor.r = r; anchor.c = 0 } focus.r = r; focus.c = usedCol() }

function busy() {
  if (props.locked) emit('error', t.value.server.busy)
  else if (props.readonly) emit('error', t.value.server.readOnly)
  return props.locked || props.readonly
}
let grip: { at: number; px: number } | null = null
/** Dragging one of several whole columns or rows that are selected resizes them all. */
function grab(e: PointerEvent, axis: 'rows' | 'columns', i: number) {
  if (e.button !== 0 || busy()) return
  const x = sel.value, col = axis === 'columns'
  const all = col ? x.r1 === 0 && x.r2 >= usedRow() && i >= x.c1 && i <= x.c2 : x.c1 === 0 && x.c2 >= usedCol() && i >= x.r1 && i <= x.r2
  const px = col ? width(i) : height(i)
  grip = { at: col ? e.clientX : e.clientY, px }
  sizing.value = { axis, px, from: all ? (col ? x.c1 : x.r1) : i, to: all ? (col ? x.c2 : x.r2) : i }
  // Keeps the cursor of the border while the pointer is away from it.
  ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
}
function resize(e: PointerEvent) {
  const s = sizing.value
  if (!grip || !s) return
  const px = grip.px + (s.axis === 'columns' ? e.clientX : e.clientY) - grip.at
  s.px = Math.round(s.axis === 'columns' ? Math.min(800, Math.max(NARROWEST, px)) : Math.min(545, Math.max(LOWEST, px)))
}
async function drop() {
  const s = sizing.value
  if (!grip || !s) return
  const same = s.px === grip.px
  grip = null
  if (same) { sizing.value = null; return }
  s.saving = true
  const { axis, from, to, px } = s
  try { await api('POST', `/books/${props.book}/resize`, { tab: props.tab.name, axis, from, to, px }) } catch (e) { if (sizing.value === s) sizing.value = null; emit('error', (e as Error).message) }
}
function letGo() { if (grip) { grip = null; sizing.value = null } }
async function edit(r: number, c: number, text = editable(cell(r, c))) {
  if (busy()) return
  pick(r, c)
  editing.value = { r, c, text, was: editable(cell(r, c)) }
  await nextTick()
  editor.value?.[0]?.focus({ preventScroll: true })
  editor.value?.[0]?.select()
}
async function save(move = 0) {
  const e = editing.value
  if (!e) return
  editing.value = null
  scroller.value?.focus({ preventScroll: true })
  // Compared with what was there when it opened: someone else may have changed the cell since, and leaving it alone must not undo that.
  if (e.text !== e.was) {
    try { await api('PUT', `/books/${props.book}/cell`, { tab: props.tab.name, r: e.r, c: e.c, text: typedNumber(e.text, lang) }) } catch (x) { emit('error', (x as Error).message) }
  }
  if (move) { pick(step(e.r, move), e.c); reveal(focus.r, focus.c) }
}
/** The formula bar opens the active cell, which may be out of view. */
function editActive() { reveal(anchor.r, anchor.c); measure(); void edit(anchor.r, anchor.c) }
function cancel() { editing.value = null; scroller.value?.focus({ preventScroll: true }) }

/** What was last copied here: the clipboard only has the text as shown, such as "R$ 10,00". */
let copied: { text: string; rows: string[][] } | null = null
async function copy() {
  const x = { ...sel.value, r2: Math.min(sel.value.r2, usedRow()), c2: Math.min(sel.value.c2, usedCol()) }
  if (x.r2 < x.r1 || x.c2 < x.c1) return
  try {
    const all = await api<{ cells: CellView[][] }>('GET', query(x))
    const cells = all.cells.filter((_, i) => map.value.shows(x.r1 + i))
    const text = cells.map(r => r.map(v => { const s = display(v, lang); return /[\t\n"]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s }).join('\t')).join('\n')
    await copyText(text)
    copied = { text, rows: cells.map(r => r.map(v => editable({ ...v, f: undefined }))) }
  } catch (e) { emit('error', t.value.noCopy((e as Error).message)) }
}
async function paste(e: ClipboardEvent) {
  // Pasting into the chat, the workbook name or an open cell is the browser's job.
  if (document.activeElement !== scroller.value) return
  const text = e.clipboardData?.getData('text/plain').replace(/\r\n?/g, '\n')
  if (!text) return
  e.preventDefault()
  if (busy()) return
  const x = { ...sel.value }
  let rows = text === copied?.text ? copied.rows : splitDelimited(text, '\t').map(r => r.map(v => typedNumber(v, lang)))
  // One value fills the whole selection.
  if (rows.length === 1 && rows[0].length === 1) rows = Array.from({ length: map.value.of(x.r2) - map.value.of(x.r1) + 1 }, () => Array(x.c2 - x.c1 + 1).fill(rows[0][0]))
  try {
    await api('POST', `/books/${props.book}/paste`, { tab: props.tab.name, r: x.r1, c: x.c1, rows })
    anchor.r = x.r1; anchor.c = x.c1
    focus.r = step(x.r1, rows.length - 1); focus.c = x.c1 + Math.max(...rows.map(r => r.length)) - 1
  } catch (err) { emit('error', t.value.noPaste((err as Error).message)) }
}
async function toggleTable() {
  if (busy()) return
  try { await api('POST', `/books/${props.book}/${table.value ? 'untable' : 'table'}`, { tab: props.tab.name, range: sel.value }) } catch (e) { emit('error', (e as Error).message) }
}
const menu = ref<{ r: number; c: number; at: { right: number; bottom: number } } | null>(null)
const menuTable = computed(() => menu.value && tableAt(menu.value.r, menu.value.c))
/** `r` is the header row of the table. */
function openMenu(r: number, c: number, button: Element | null | undefined) {
  if (!button || busy()) return
  const { right, bottom } = button.getBoundingClientRect()
  menu.value = { r, c, at: { right, bottom } }
}
function closeMenu() { menu.value = null; scroller.value?.focus({ preventScroll: true }) }
async function clear() {
  if (busy()) return
  try { await api('POST', `/books/${props.book}/clear`, { tab: props.tab.name, range: sel.value }) } catch (e) { emit('error', (e as Error).message) }
}
function key(e: KeyboardEvent) {
  if (editing.value) return
  const ctrl = e.ctrlKey || e.metaKey
  const page = Math.max(1, Math.floor(view.h / ROW) - 2)
  const here = map.value.of(focus.r), end = map.value.of(usedRow())
  const moves: Record<string, [number, number]> = {
    ArrowUp: [ctrl ? -here : -1, 0], ArrowDown: [ctrl ? end - here : 1, 0], ArrowLeft: [0, ctrl ? -focus.c : -1], ArrowRight: [0, ctrl ? usedCol() - focus.c : 1],
    PageUp: [-page, 0], PageDown: [page, 0], Home: [ctrl ? -here : 0, -focus.c], End: [ctrl ? end - here : 0, usedCol() - focus.c],
  }
  const m = moves[e.key]
  if (e.altKey && e.key === 'ArrowDown') { const x = tableAt(anchor.r, anchor.c); if (x) openMenu(x.r1, anchor.c, scroller.value!.querySelector(`[data-menu="${cellName(x.r1, anchor.c)}"]`)) }
  else if (m) { pick(step(focus.r, m[0]), focus.c + m[1], e.shiftKey); reveal(focus.r, focus.c) }
  else if (e.key === 'Enter' || e.key === 'F2') void edit(anchor.r, anchor.c)
  else if (e.key === 'Delete' || e.key === 'Backspace') void clear()
  // Typing replaces the cell. The key is not cancelled, so it lands in the input that just opened, accents included.
  else if (!e.isComposing && (e.key === 'Dead' || (e.key.length === 1 && (e.getModifierState('AltGraph') || (!ctrl && !e.altKey))))) return void edit(anchor.r, anchor.c, '')
  else if (ctrl && e.key.toLowerCase() === 'a') { anchor.r = anchor.c = 0; focus.r = usedRow(); focus.c = usedCol() }
  else if (ctrl && e.key.toLowerCase() === 'c') void copy()
  else return
  e.preventDefault()
}

const measure = () => { const el = scroller.value!; view.top = el.scrollTop; view.left = el.scrollLeft; view.w = el.clientWidth; view.h = el.clientHeight }
const onSmall = () => { pinned.value = small.matches }
let sizes: ResizeObserver
onMounted(() => {
  sizes = new ResizeObserver(measure)
  sizes.observe(scroller.value!)
  addEventListener('pointerup', up)
  addEventListener('pointermove', resize)
  addEventListener('pointerup', drop)
  addEventListener('pointercancel', letGo)
  document.addEventListener('paste', paste)
  small.addEventListener('change', onSmall)
})
onUnmounted(() => { sizes.disconnect(); removeEventListener('pointerup', up); removeEventListener('pointermove', resize); removeEventListener('pointerup', drop); removeEventListener('pointercancel', letGo); document.removeEventListener('paste', paste); small.removeEventListener('change', onSmall) })

/** The chart to bring into view, which may still be on its way from the server. */
let wanted: number | undefined
async function reach() {
  if (wanted === undefined || !charts.value.length) return
  const c = charts.value.find(v => v.id === wanted)
  wanted = undefined
  // The sheet first grows to have room for the chart.
  await nextTick()
  if (!c || !scroller.value) return
  const { x, y } = chartPlace(c.at)
  scroller.value.scrollTo({ left: x - edge.value - 24, top: y - ROW - 24 })
}
watch(charts, reach)
async function show(x: Change) { await nextTick(); if (x.chart !== undefined) { wanted = x.chart; return reach() } pick(step(x.r1, 0), x.c1); reveal(focus.r, focus.c) }
/** Scrolls to a place without changing the selection. */
async function visit(x: Rect) { await nextTick(); reveal(x.r1, x.c1) }
defineExpose({ show, visit })
</script>

<template>
  <div class="formula"><b>{{ rectName(sel) }}</b><button type="button" class="content" :aria-label="t.edit(cellName(anchor.r, anchor.c))" @click="editActive">{{ editable(cell(anchor.r, anchor.c)) }}</button><span v-if="readonly" class="hint">{{ t.team.readOnly }}</span><button v-else type="button" class="btn quiet toggle" :aria-pressed="!!table" :title="table ? t.tableOff : t.tableOn" @click="toggleTable">{{ t.table }}</button></div>
  <div ref="scroller" class="scroller grid" role="grid" tabindex="0" :aria-label="tab.name" :aria-rowcount="rows" :aria-colcount="cols" :aria-activedescendant="`cell-${focus.r}-${focus.c}`" @scroll.passive="measure" @keydown="key">
    <div class="canvas" :style="{ '--head': `${HEAD}px`, width: `${total}px`, height: `${tops.top(places) + ROW}px` }">
      <div class="heads" role="row">
        <div class="corner" />
        <div v-for="c in shownCols" :key="c" class="colhead" role="columnheader" :class="{ on: c >= sel.c1 && c <= sel.c2, pin: pin(c) }" :style="place(c)" @click="pickCol(c, $event.shiftKey)">{{ colName(c) }}<span class="sizer" :class="{ on: sized('columns', c) }" aria-hidden="true" @pointerdown.stop="grab($event, 'columns', c)" @click.stop /></div>
        <div v-if="frozen" class="line frozen" :style="{ '--row': `${height(frozen.r)}px`, width: `${total}px` }">
          <div class="rowhead" @click="pickRow(frozen.r, $event.shiftKey)">{{ frozen.r + 1 }}</div>
          <div v-for="c in frozen.cols" :key="c" class="cell" v-bind="look(frozen.r, c)" @pointerdown="down($event, frozen.r, c)">{{ shown(frozen.r, c) }}<button type="button" class="thmenu" tabindex="-1" :data-menu="cellName(frozen.r, c)" :class="{ on: filteredBy(frozen.r, c) }" :aria-label="t.columnMenu(shown(frozen.r, c) || colName(c), filteredBy(frozen.r, c))" aria-haspopup="dialog" @pointerdown.stop @click="openMenu(frozen!.r, c, $event.currentTarget as Element)">v</button></div>
        </div>
      </div>
      <div v-for="r in shownRows" :key="r" class="line" role="row" :aria-rowindex="r + 1" :style="{ '--row': `${height(r)}px`, top: `${topOf(r) + ROW}px`, width: `${total}px` }">
        <div class="rowhead" role="rowheader" :class="{ on: r >= sel.r1 && r <= sel.r2 }" @click="pickRow(r, $event.shiftKey)">{{ r + 1 }}<span class="sizer" :class="{ on: sized('rows', r) }" aria-hidden="true" @pointerdown.stop="grab($event, 'rows', r)" @click.stop /></div>
        <template v-for="c in shownCols" :key="c">
          <input v-if="editing?.r === r && editing.c === c" ref="editor" v-model="editing.text" :class="['celledit', { pin: pin(c) }]" :aria-label="t.edit(cellName(r, c))" :style="{ ...place(c), width: `${Math.max(width(c), 220)}px` }"
            @keydown.enter.prevent.stop="save(1)" @keydown.esc.stop="cancel" @keydown.tab.prevent="save()" @blur="save()">
          <div v-else :id="`cell-${r}-${c}`" class="cell" role="gridcell" :aria-selected="inside(r, c)" :title="cell(r, c).f" v-bind="look(r, c)" @pointerdown="down($event, r, c)" @pointerenter="over(r, c)" @dblclick="edit(r, c)"><span v-if="spill(r, c)" class="spill" :style="{ maxWidth: `${spill(r, c)}px` }">{{ shown(r, c) }}</span><template v-else>{{ shown(r, c) }}</template><button v-if="isHead(r, c)" type="button" class="thmenu" tabindex="-1" :data-menu="cellName(r, c)" :class="{ on: filteredBy(r, c) }" :aria-label="t.columnMenu(shown(r, c) || colName(c), filteredBy(r, c))" aria-haspopup="dialog" @pointerdown.stop @dblclick.stop @click="openMenu(r, c, $event.currentTarget as Element)">v</button></div>
        </template>
      </div>
      <div v-for="p in others" :key="p.n" class="other" :class="{ low: p.low }" :data-person="(p.n - 1) % 6 + 1" :style="p.style" aria-hidden="true"><span>{{ p.name }}</span></div>
      <ChartLayer v-if="charts.length" :book="book" :tab="tab.name" :version="version" :charts="charts" :changed="newCharts" :place="chartPlace" :find="chartFind" :seen="view" :busy="busy" @error="emit('error', $event)" @leave="scroller?.focus()" />
    </div>
  </div>
  <TableMenu v-if="menu && menuTable" :book="book" :tab="tab.name" :row="menu.r" :column="menu.c" :title="shown(menu.r, menu.c) || colName(menu.c)" :filter="menuTable.filters[menu.c]" :at="menu.at" @close="closeMenu" @error="emit('error', $event)" />
</template>
