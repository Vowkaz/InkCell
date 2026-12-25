<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { display } from '../../shared/format.ts'
import type { Rect, Stats, TabInfo } from '../../shared/types.ts'
import { api } from './api.ts'
import { copyText } from './clipboard.ts'
import { t } from './lang.ts'

const props = defineProps<{ book: number; tab: TabInfo; version: number; selection: Rect }>()
const emit = defineEmits<{ error: [string] }>()
const stats = ref<Stats | null>(null)
const copied = ref('')

let timer: ReturnType<typeof setTimeout>, latest = 0
watch(() => [props.selection, props.version, props.tab.name] as const, ([x]) => {
  clearTimeout(timer)
  const turn = ++latest
  if (x.r1 === x.r2 && x.c1 === x.c2) { stats.value = null; return }
  // Dragging changes the selection many times a second.
  timer = setTimeout(async () => {
    const q = new URLSearchParams({ tab: props.tab.name, r1: `${x.r1}`, c1: `${x.c1}`, r2: `${x.r2}`, c2: `${x.c2}` })
    // A failure only leaves the totals out: the tab may have just been renamed.
    const got = await api<Stats>('GET', `/books/${props.book}/stats?${q}`).catch(() => null)
    if (turn === latest) stats.value = got
  }, 120)
}, { immediate: true })
onUnmounted(() => { clearTimeout(timer); latest++ })

const lang = navigator.language
const plain = (v: number) => v.toLocaleString(lang, { maximumFractionDigits: Math.abs(v) >= 1 ? 4 : 12 })
const list = computed(() => {
  const s = stats.value
  if (!s?.count) return []
  const { numFmt } = s
  const item = (name: string, v: number, fmt = numFmt) => ({ name, shown: fmt ? display({ v, s: { numFmt: fmt } }, lang) : plain(v), copy: s.sum === undefined ? display({ v, s: { numFmt: fmt } }, lang) : display({ v }, lang) })
  // A format without decimals would round an average into another number.
  const fine = numFmt === '0%' ? '0.00%' : numFmt?.includes('.') ? numFmt : ''
  return [
    ...(s.sum === undefined ? [] : [item(t.value.sum, s.sum), item(t.value.average, s.sum / s.numbers, fine)]),
    item(t.value.count, s.count, ''),
    ...(s.numbers && (s.sum !== undefined || numFmt) ? [item(t.value.min, s.min!), item(t.value.max, s.max!)] : []),
  ]
})
const rows = computed(() => {
  const { tables = [], hidden = [] } = props.tab, at = props.selection
  const filtered = tables.filter(x => Object.keys(x.filters).length)
  // The table of the selection, or the only one with a filter.
  const table = filtered.find(x => at.r1 >= x.r1 && at.r1 <= x.r2 && at.c1 >= x.c1 && at.c1 <= x.c2) ?? (filtered.length === 1 ? filtered[0] : undefined)
  if (!table) return ''
  const all = table.r2 - table.r1
  return t.value.rowsShown((all - hidden.reduce((n, [a, b]) => n + Math.max(0, Math.min(b, table.r2) - Math.max(a, table.r1 + 1) + 1), 0)).toLocaleString(lang), all.toLocaleString(lang))
})
async function copy(name: string, value: string) {
  try {
    await copyText(value)
    copied.value = name
    setTimeout(() => { if (copied.value === name) copied.value = '' }, 1500)
  } catch (e) { emit('error', t.value.noCopy((e as Error).message)) }
}
</script>

<template>
  <div v-if="rows || list.length" class="stats" role="group" :aria-label="t.totals">
    <span v-if="rows">{{ rows }}</span>
    <button v-for="x in list" :key="x.name" type="button" :title="t.copyTotal(x.name)" @click="copy(x.name, x.copy)">{{ x.name }} <b>{{ copied === x.name ? t.copied : x.shown }}</b></button>
    <span class="sr" role="status">{{ copied && t.copied }}</span>
  </div>
</template>
