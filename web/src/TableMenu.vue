<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, useTemplateRef, watch } from 'vue'
import { display } from '../../shared/format.ts'
import type { ColumnValue, Filter } from '../../shared/types.ts'
import { api } from './api.ts'
import { t } from './lang.ts'

const props = defineProps<{ book: number; tab: string; row: number; column: number; title: string; filter?: Filter; at: { right: number; bottom: number } }>()
const emit = defineEmits<{ close: []; error: [string] }>()

const box = useTemplateRef('box')
const spot = ref<Record<string, string>>({})
const query = ref('')
const found = ref<{ total: number; values: ColumnValue[] } | null>(null)
/** The values that differ from the rest: the only ones shown with `keep`, the only ones hidden without it. */
const keep = ref(props.filter?.keep ?? false)
const chosen = reactive(new Set(props.filter?.values))
const on = (key: string) => chosen.has(key) === keep.value
const flip = (key: string) => { if (!chosen.delete(key)) chosen.add(key) }
/** With a search, this goes only for what was found. */
function mark(all: boolean) {
  if (!query.value.trim()) { keep.value = !all; chosen.clear(); return }
  for (const { key } of found.value?.values ?? []) if (on(key) !== all) flip(key)
}
const nothing = computed(() => keep.value && !chosen.size)

let latest = 0, timer: ReturnType<typeof setTimeout>
async function load() {
  const turn = ++latest
  try {
    const got = await api<{ total: number; values: ColumnValue[] }>('GET', `/books/${props.book}/values?${new URLSearchParams({ tab: props.tab, r: `${props.row}`, c: `${props.column}`, q: query.value })}`)
    if (turn === latest) found.value = got
  } catch (e) { if (turn === latest) { emit('error', (e as Error).message); box.value?.close() } }
}
watch(query, () => { clearTimeout(timer); timer = setTimeout(load, 150) })

async function send(path: string, body: object) {
  box.value?.close()
  try { await api('POST', `/books/${props.book}/${path}`, { tab: props.tab, r: props.row, c: props.column, ...body }) } catch (e) { emit('error', (e as Error).message) }
}
const sort = (descending: boolean) => send('sort', { descending })
const apply = () => { if (!nothing.value) void send('filter', { filter: keep.value || chosen.size ? { keep: keep.value, values: [...chosen] } : null }) }
const lang = navigator.language

onMounted(() => {
  box.value!.showModal()
  // Under its button when there is room. On a narrow screen it opens in the middle.
  if (matchMedia('(min-width: 861px)').matches) {
    const top = Math.max(8, Math.min(props.at.bottom, innerHeight - 528))
    spot.value = { margin: '0', top: `${top}px`, left: `${Math.max(8, Math.min(props.at.right - 320, innerWidth - 336))}px` }
  }
  void load()
})
onUnmounted(() => { clearTimeout(timer); latest++ })
</script>

<template>
  <dialog ref="box" class="tablemenu" aria-labelledby="tablemenu-title" :style="spot" @close="emit('close')" @pointerdown.self="box!.close()">
    <header><h2 id="tablemenu-title" class="rule">{{ title }}</h2><button type="button" class="btn quiet" @click="box!.close()">{{ t.close }}</button></header>
    <form class="body" @submit.prevent="apply">
      <button type="button" class="btn" @click="sort(false)">{{ t.sortUp }}</button>
      <button type="button" class="btn" @click="sort(true)">{{ t.sortDown }}</button>
      <input v-model="query" class="field" type="search" :aria-label="t.findValue" :placeholder="t.findValue">
      <div class="marks"><button type="button" class="btn quiet" @click="mark(true)">{{ t.all }}</button><button type="button" class="btn quiet" @click="mark(false)">{{ t.noneOf }}</button></div>
      <ul class="checks" :aria-label="t.valuesShown">
        <li v-for="x in found?.values" :key="x.key"><label><input type="checkbox" class="sr" :checked="on(x.key)" @change="flip(x.key)"><span>{{ display(x.cell, lang) || t.blank }}</span><small>{{ x.count.toLocaleString(lang) }}</small></label></li>
        <li v-if="found && !found.total">{{ t.noValues }}</li>
      </ul>
      <p v-if="found && found.total > found.values.length">{{ t.moreValues(found.values.length.toLocaleString(lang), found.total.toLocaleString(lang)) }}</p>
      <button class="btn primary" :disabled="nothing">{{ t.apply }}</button>
    </form>
  </dialog>
</template>
