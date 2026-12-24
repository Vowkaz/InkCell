<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import type { ChartAt, ChartView } from '../../shared/types.ts'
import { api } from './api.ts'
import ChartFigure from './ChartFigure.vue'
import { t } from './lang.ts'

const props = defineProps<{
  book: number; tab: string; version: number; charts: ChartView[]
  /** The charts that the last request changed. */
  changed: number[]
  /** Turns a cell into pixels of the sheet and back. */
  place: (at: ChartAt) => { x: number; y: number }
  find: (x: number, y: number) => Pick<ChartAt, 'r' | 'c' | 'dx' | 'dy'>
  /** The part of the sheet on the screen. */
  seen: { top: number; left: number; w: number; h: number }
  /** Tells the person why nothing can change now, if so. */
  busy: () => boolean
}>()
const emit = defineEmits<{ error: [string]; leave: [] }>()

interface Moved { tab: string; id: number; x: number; y: number; w: number; h: number; saving?: boolean }
const chosen = ref<number | null>(null)
/** The chart being moved or resized, until the workbook has its new place. */
const moved = ref<Moved | null>(null)
const boxes = computed(() => props.charts.map(view => ({ view, ...(moved.value?.id === view.id ? moved.value : { ...props.place(view.at), w: view.at.w, h: view.at.h }) }))
  .filter(b => b.view.id === chosen.value || (b.x < props.seen.left + props.seen.w + 200 && b.x + b.w > props.seen.left - 200 && b.y < props.seen.top + props.seen.h + 200 && b.y + b.h > props.seen.top - 200)))
// The new places come after the new version, and until then the old ones would show.
watch(() => props.charts, () => { if (moved.value?.saving) moved.value = null })
watch(() => props.tab, () => { flush(); chosen.value = null; moved.value = null })

const kind = (type: string) => type.split('+').map(k => { const name = k.replace(/3D$/, ''); return Object.hasOwn(t.value.chart.kinds, name) ? t.value.chart.kinds[name] : t.value.chart.kinds.chart }).join(' + ') + (/3D/.test(type) ? ' 3D' : '')
const start = (id: number): Moved => { const v = props.charts.find(c => c.id === id)!; return { tab: props.tab, id, ...props.place(v.at), w: v.at.w, h: v.at.h } }
const plain = (ranges: string[]) => ranges.map(r => r.replaceAll('$', ''))
const limit = (n: number, low: number) => Math.round(Math.min(4000, Math.max(low, n)))

let grip: { px: number; py: number; from: Moved; size: boolean; went: boolean } | null = null
function down(e: PointerEvent, id: number, size = false) {
  if (e.button !== 0) return
  const again = chosen.value === id
  chosen.value = id
  flush()
  // On a touch screen the first touch chooses, so that a chart does not get in the way of scrolling.
  if ((e.pointerType !== 'mouse' && !again) || moved.value?.saving || props.busy()) return
  grip = { px: e.clientX, py: e.clientY, from: start(id), size, went: false }
  ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
}
function drag(e: PointerEvent) {
  if (!grip) return
  const [x, y] = [e.clientX - grip.px, e.clientY - grip.py]
  if (!grip.went && Math.hypot(x, y) < 4) return
  grip.went = true
  const { from } = grip
  moved.value = grip.size ? { ...from, w: limit(from.w + x, 120), h: limit(from.h + y, 80) } : { ...from, x: Math.max(0, from.x + x), y: Math.max(0, from.y + y) }
}
function drop() { const went = grip?.went; grip = null; if (went) void save() }
function cancel() { if (grip) { grip = null; moved.value = null } }

async function send(path: string, payload: object, tab = props.tab) {
  try { await api('POST', `/books/${props.book}/${path}`, { tab, ...payload }); return true } catch (e) { emit('error', (e as Error).message); return false }
}
const target = (m: Moved) => ({ ...props.find(m.x, m.y), w: m.w, h: m.h })
async function save(m = moved.value, at = m && target(m)) {
  if (!m) return
  m.saving = true
  if (!await send('chart', { chart: m.id, at }, m.tab) && moved.value === m) moved.value = null
}
async function remove(id: number) {
  if (props.busy()) return
  clearTimeout(later)
  waiting = null
  if (moved.value?.id === id) moved.value = null
  if (await send('chart/delete', { chart: id })) { chosen.value = null; emit('leave') }
}

let later = 0
/** What the keys have moved so far, as the place it had in its own tab. */
let waiting: { m: Moved; at: ChartAt } | null = null
function flush() { clearTimeout(later); const x = waiting; waiting = null; if (x) void save(x.m, x.at) }
onUnmounted(flush)
function key(e: KeyboardEvent, id: number) {
  // The sheet around it would take the same keys for its cells.
  e.stopPropagation()
  if (e.target !== e.currentTarget) return
  if (e.key === 'Escape') { cancel(); chosen.value = null; emit('leave'); return }
  if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); void remove(id); return }
  const by = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[e.key]
  if (!by || e.ctrlKey || e.metaKey || e.altKey) return
  e.preventDefault()
  if (moved.value && moved.value.id !== id) { flush(); moved.value = null }
  if (moved.value?.saving || props.busy()) return
  const m = moved.value ?? start(id)
  moved.value = e.shiftKey ? { ...m, w: limit(m.w + by[0] * 10, 120), h: limit(m.h + by[1] * 10, 80) } : { ...m, x: Math.max(0, m.x + by[0] * 10), y: Math.max(0, m.y + by[1] * 10) }
  // Several presses in a row are one change.
  clearTimeout(later)
  waiting = { m: moved.value!, at: target(moved.value!) }
  later = window.setTimeout(flush, 500)
}
function away(e: PointerEvent) { if (!(e.target as Element).closest?.('.chart')) chosen.value = null }
document.addEventListener('pointerdown', away, true)
onUnmounted(() => document.removeEventListener('pointerdown', away, true))
</script>

<template>
  <figure v-for="b in boxes" :key="b.view.id" class="chart" :class="{ on: chosen === b.view.id, changed: changed.includes(b.view.id), moving: moved?.id === b.view.id && !moved.saving }" tabindex="0" :aria-label="t.chart.label(kind(b.view.type), b.view.name, plain(b.view.ranges).join(', '))" :style="{ transform: `translate(${b.x}px, ${b.y}px)`, width: `${b.w}px`, height: `${b.h}px` }"
    @focus="chosen = b.view.id" @keydown="key($event, b.view.id)" @pointerdown.stop="down($event, b.view.id)" @pointermove="drag" @pointerup="drop" @pointercancel="cancel">
    <ChartFigure v-if="b.view.drawn" :view="b.view" :w="b.w - 2" :h="b.h - 2" :quiet="moved?.id === b.view.id" />
    <div v-else class="undrawn"><b>{{ b.view.name }}</b><span>{{ kind(b.view.type) }}</span><span>{{ plain(b.view.ranges).slice(0, 6).join(', ') }}</span><span>{{ t.chart.undrawn }}</span></div>
    <button type="button" class="thmenu" :aria-label="t.chart.remove(b.view.name)" @pointerdown.stop @click="remove(b.view.id)">x</button>
    <span class="grip" aria-hidden="true" @pointerdown.stop="down($event, b.view.id, true)" @pointermove.stop="drag" @pointerup.stop="drop" @pointercancel="cancel" />
  </figure>
</template>
