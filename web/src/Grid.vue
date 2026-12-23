<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, useTemplateRef, watch } from 'vue'
import { cellName, colName, rectName } from '../../shared/a1.ts'
import { splitDelimited } from '../../shared/delimited.ts'
import { display, editable, typedNumber } from '../../shared/format.ts'
import type { CellView, Change, Rect, TabInfo } from '../../shared/types.ts'
import { api } from './api.ts'
import { t } from './lang.ts'
import { rowMap } from './rows.ts'
import { darkFill, darkText } from './shade.ts'
import TableMenu from './TableMenu.vue'
import { dark } from './theme.ts'

const props = defineProps<{ book: number; tab: TabInfo; version: number; changes: Change[]; locked: boolean }>()
const emit = defineEmits<{ select: [Rect]; error: [string] }>()

const ROW = 28, WIDTH = 110, WIDEST = 260, CR = 100, CC = 40
const scroller = useTemplateRef('scroller')
const editor = useTemplateRef<HTMLInputElement[]>('editor')
const view = reactive({ top: 0, left: 0, w: 1200, h: 800 })
const anchor = reactive({ r: 0, c: 0 })
const focus = reactive({ r: 0, c: 0 })
const editing = ref<{ r: number; c: number; text: string } | null>(null)
const chunks = reactive(new Map<string, { version: number; cells: CellView[][]; needs: number[] }>())
const loading = new Set<string>()

const rows = computed(() => Math.max(100, props.tab.rows + 30))
const cols = computed(() => Math.max(26, props.tab.cols + 5))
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
/** Left edge of every column, plus the total width. */
const lefts = computed(() => {
  const out = [HEAD.value]
  for (let c = 0; c < cols.value; c++) {
    const w = Math.max(props.tab.widths[c] ?? WIDTH, needs.value[c] ?? 0)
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
const shownRows = computed(() => {
  const a = Math.max(0, Math.floor(view.top / ROW) - 5)
  const b = Math.min(places.value - 1, Math.ceil((view.top + view.h) / ROW) + 5)
  return Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => map.value.at(a + i))
})
const shownCols = computed(() => {
  const out: number[] = []
  for (let c = 0; c < cols.value; c++) if ((pinned.value && c === 0) || lefts.value[c + 1] > view.left && lefts.value[c] < view.left + view.w) out.push(c)
  return out
})
const table = computed(() => props.tab.table)
/** Once its header scrolls away, a copy of it stays under the column letters while there are rows of the table below. */
const frozen = computed(() => !!table.value && view.top > map.value.of(table.value.r1) * ROW && view.top < (map.value.of(table.value.r2 + 1) - 1) * ROW)
const headCols = computed(() => shownCols.value.filter(c => c >= table.value!.c1 && c <= table.value!.c2))
const sel = computed<Rect>(() => ({ r1: Math.min(anchor.r, focus.r), c1: Math.min(anchor.c, focus.c), r2: Math.max(anchor.r, focus.r), c2: Math.max(anchor.c, focus.c) }))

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
  if (frozen.value) rs.unshift(table.value!.r1)
  const cs = shownCols.value.filter(c => c < props.tab.cols)
  if (!rs.length || !cs.length) return
  // Rows on the screen can be far apart in the sheet, so only the blocks that have one are needed.
  for (const a of new Set(rs.map(r => Math.floor(r / CR)))) for (let b = Math.floor(cs[0] / CC); b <= Math.floor(cs.at(-1)! / CC); b++) {
    const key = `${a}:${b}`
    if (!loading.has(key) && (chunks.get(key)?.version ?? 0) < props.version) void fetchChunk(key, a, b)
  }
}
watch(() => props.tab.name, () => { chunks.clear(); editing.value = null; menu.value = null; pick(0, 0) })
watch(map, m => { if (!m.shows(anchor.r) || !m.shows(focus.r)) pick(m.at(m.of(anchor.r)), anchor.c) })
watch([shownRows, shownCols, () => props.version, () => props.tab.name], load, { immediate: true, flush: 'post' })
watch(sel, x => emit('select', x), { immediate: true })
watch(() => props.locked, on => { if (on) { editing.value = null; menu.value = null } })

const light = (hex: string) => { const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)); return r * .299 + g * .587 + b * .114 }
const here = computed(() => props.changes.filter(x => x.tab === props.tab.name))
const changed = (r: number, c: number) => here.value.some(x => r >= x.r1 && r <= x.r2 && c >= x.c1 && c <= x.c2)
const inside = (r: number, c: number) => { const x = sel.value; return r >= x.r1 && r <= x.r2 && c >= x.c1 && c <= x.c2 }
const single = computed(() => sel.value.r1 === sel.value.r2 && sel.value.c1 === sel.value.c2)

const inTable = (r: number, c: number) => { const x = table.value; return !!x && r >= x.r1 && r <= x.r2 && c >= x.c1 && c <= x.c2 }
const isHead = (r: number, c: number) => r === table.value?.r1 && inTable(r, c)
const banded = (r: number, c: number) => inTable(r, c) && (map.value.of(r) - map.value.of(table.value!.r1)) % 2 === 0
const pin = (c: number) => pinned.value && c === 0
const place = (c: number): Record<string, string> => ({ width: `${width(c)}px`, ...(!pin(c) && { left: `${lefts.value[c]}px` }) })
function look(r: number, c: number) {
  const v = cell(r, c), s = v.s ?? {}
  const mark = changed(r, c), pickd = inside(r, c) && !single.value
  const style: Record<string, string> = place(c)
  if (s.bold) style.fontWeight = '700'
  if (s.italic) style.fontStyle = 'italic'
  if (s.align) style.textAlign = s.align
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
  if ((pin(c) && view.left > 0) || isHead(r, c) || typeof v.v !== 'string' || v.v.length < 8 || (v.s?.align && v.s.align !== 'left')) return 0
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
  const y = map.value.of(r) * ROW, x = lefts.value[c]
  // The header that stays in place covers one row.
  const top = y - (table.value && r > table.value.r1 && r <= table.value.r2 ? ROW : 0)
  if (top < el.scrollTop) el.scrollTop = top
  else if (y + ROW * 2 > el.scrollTop + el.clientHeight) el.scrollTop = y + ROW * 2 - el.clientHeight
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
  return props.locked
}
async function edit(r: number, c: number, text = editable(cell(r, c))) {
  if (busy()) return
  pick(r, c)
  editing.value = { r, c, text }
  await nextTick()
  editor.value?.[0]?.focus({ preventScroll: true })
  editor.value?.[0]?.select()
}
async function save(move = 0) {
  const e = editing.value
  if (!e) return
  editing.value = null
  scroller.value?.focus({ preventScroll: true })
  if (e.text !== editable(cell(e.r, e.c))) {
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
    await navigator.clipboard.writeText(text)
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
  try { await api('POST', `/books/${props.book}/table`, { tab: props.tab.name, range: table.value ? null : sel.value }) } catch (e) { emit('error', (e as Error).message) }
}
const menu = ref<{ c: number; at: { right: number; bottom: number } } | null>(null)
function openMenu(c: number, button: Element | null | undefined) {
  if (!button || busy()) return
  const { right, bottom } = button.getBoundingClientRect()
  menu.value = { c, at: { right, bottom } }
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
  if (e.altKey && e.key === 'ArrowDown') { if (inTable(anchor.r, anchor.c)) openMenu(anchor.c, scroller.value!.querySelector(`[data-menu="${anchor.c}"]`)) }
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
  document.addEventListener('paste', paste)
  small.addEventListener('change', onSmall)
})
onUnmounted(() => { sizes.disconnect(); removeEventListener('pointerup', up); document.removeEventListener('paste', paste); small.removeEventListener('change', onSmall) })

async function show(x: Rect) { await nextTick(); pick(step(x.r1, 0), x.c1); reveal(focus.r, focus.c) }
defineExpose({ show })
</script>

<template>
  <div class="formula"><b>{{ rectName(sel) }}</b><button type="button" class="content" :aria-label="t.edit(cellName(anchor.r, anchor.c))" @click="editActive">{{ editable(cell(anchor.r, anchor.c)) }}</button><button type="button" class="btn quiet toggle" :aria-pressed="!!table" :title="table ? t.tableOff : t.tableOn" @click="toggleTable">{{ t.table }}</button></div>
  <div ref="scroller" class="scroller grid" role="grid" tabindex="0" :aria-label="tab.name" :aria-rowcount="rows" :aria-colcount="cols" :aria-activedescendant="`cell-${focus.r}-${focus.c}`" @scroll.passive="measure" @keydown="key">
    <div class="canvas" :style="{ '--head': `${HEAD}px`, width: `${total}px`, height: `${(places + 1) * ROW}px` }">
      <div class="heads" role="row">
        <div class="corner" />
        <div v-for="c in shownCols" :key="c" class="colhead" role="columnheader" :class="{ on: c >= sel.c1 && c <= sel.c2, pin: pin(c) }" :style="place(c)" @click="pickCol(c, $event.shiftKey)">{{ colName(c) }}</div>
        <div v-if="frozen" class="line frozen" :style="{ width: `${total}px` }">
          <div class="rowhead" @click="pickRow(table!.r1, $event.shiftKey)">{{ table!.r1 + 1 }}</div>
          <div v-for="c in headCols" :key="c" class="cell" v-bind="look(table!.r1, c)" @pointerdown="down($event, table!.r1, c)">{{ shown(table!.r1, c) }}<button type="button" class="thmenu" tabindex="-1" :data-menu="c" :class="{ on: table!.filters[c] }" :aria-label="t.columnMenu(shown(table!.r1, c) || colName(c), !!table!.filters[c])" aria-haspopup="dialog" @pointerdown.stop @click="openMenu(c, $event.currentTarget as Element)">v</button></div>
        </div>
      </div>
      <div v-for="r in shownRows" :key="r" class="line" role="row" :aria-rowindex="r + 1" :style="{ top: `${(map.of(r) + 1) * ROW}px`, width: `${total}px` }">
        <div class="rowhead" role="rowheader" :class="{ on: r >= sel.r1 && r <= sel.r2 }" @click="pickRow(r, $event.shiftKey)">{{ r + 1 }}</div>
        <template v-for="c in shownCols" :key="c">
          <input v-if="editing?.r === r && editing.c === c" ref="editor" v-model="editing.text" :class="['celledit', { pin: pin(c) }]" :aria-label="t.edit(cellName(r, c))" :style="{ ...place(c), width: `${Math.max(width(c), 220)}px` }"
            @keydown.enter.prevent.stop="save(1)" @keydown.esc.stop="cancel" @keydown.tab.prevent="save()" @blur="save()">
          <div v-else :id="`cell-${r}-${c}`" class="cell" role="gridcell" :aria-selected="inside(r, c)" :title="cell(r, c).f" v-bind="look(r, c)" @pointerdown="down($event, r, c)" @pointerenter="over(r, c)" @dblclick="edit(r, c)"><span v-if="spill(r, c)" class="spill" :style="{ maxWidth: `${spill(r, c)}px` }">{{ shown(r, c) }}</span><template v-else>{{ shown(r, c) }}</template><button v-if="isHead(r, c)" type="button" class="thmenu" tabindex="-1" :data-menu="c" :class="{ on: table!.filters[c] }" :aria-label="t.columnMenu(shown(r, c) || colName(c), !!table!.filters[c])" aria-haspopup="dialog" @pointerdown.stop @dblclick.stop @click="openMenu(c, $event.currentTarget as Element)">v</button></div>
        </template>
      </div>
    </div>
  </div>
  <TableMenu v-if="menu && table" :book="book" :tab="tab.name" :column="menu.c" :title="shown(table.r1, menu.c) || colName(menu.c)" :filter="table.filters[menu.c]" :at="menu.at" @close="closeMenu" @error="emit('error', $event)" />
</template>
