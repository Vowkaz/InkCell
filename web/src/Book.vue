<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { rectName } from '../../shared/a1.ts'
import type { BookState, Rect, Revision, ServerEvent } from '../../shared/types.ts'
import { api } from './api.ts'
import Chat from './Chat.vue'
import Grid from './Grid.vue'
import PixelSprite from './PixelSprite.vue'

const props = defineProps<{ id: number }>()
const state = ref<BookState | null>(null)
const tabName = ref('')
const selection = ref<Rect>({ r1: 0, c1: 0, r2: 0, c2: 0 })
const marked = ref<number | null>(null)
const draft = ref('')
const pending = ref(false)
const error = ref('')
const lost = ref(false)
/** On a narrow screen only one of the two shows at a time. */
const pane = ref<'sheet' | 'chat'>('sheet')
const news = ref(false)
const grid = useTemplateRef('grid')
const history = useTemplateRef('history')

const tab = computed(() => state.value?.tabs.find(t => t.name === tabName.value) ?? state.value?.tabs[0])
const last = computed(() => state.value?.revisions.at(-1))
const canUndo = computed(() => !!state.value && state.value.revisions.length > 1 && !state.value.turn && !pending.value)
const changes = computed(() => (state.value?.turn ? [] : state.value?.revisions.find(r => r.id === marked.value)?.changes ?? []))
const versions = computed(() => [...(state.value?.revisions ?? [])].reverse())

watch(() => last.value?.id, () => { marked.value = last.value?.kind === 'claude' ? last.value.id : null })
watch(() => !!state.value?.turn, (on, was) => { news.value = was && !on && pane.value === 'sheet' })
watch(pane, () => { news.value = false })
watch(() => state.value?.name, n => { if (n) document.title = `${n} - Sheets` })

let source: EventSource
let index = 0
onMounted(() => {
  source = new EventSource(`/api/books/${props.id}/events`)
  source.onmessage = m => {
    lost.value = false
    const e = JSON.parse(m.data) as ServerEvent
    if (e.type === 'state') state.value = e.state
    else if (!state.value?.turn) return
    else state.value.turn.phase = e.phase
    // Follow a renamed tab by position; fall back to the first if it is gone.
    const tabs = state.value!.tabs
    if (!tabs.some(t => t.name === tabName.value)) tabName.value = (tabs[index] ?? tabs[0]).name
    index = tabs.findIndex(t => t.name === tabName.value)
  }
  source.onerror = () => { lost.value = true }
})
onUnmounted(() => source.close())

async function attempt(fn: () => Promise<unknown>) {
  error.value = ''
  pending.value = true
  try { await fn(); return true } catch (e) { error.value = (e as Error).message; return false } finally { pending.value = false }
}
async function send(text: string, model: string, withSelection: boolean) {
  const ok = await attempt(() => api('POST', `/books/${props.id}/messages`, { text, model, ...(withSelection && tab.value && { selection: { tab: tab.value.name, range: selection.value } }) }))
  if (ok) draft.value = ''
}
const stop = () => attempt(() => api('POST', `/books/${props.id}/cancel`, {}))
const revert = (revision: number) => attempt(() => api('POST', `/books/${props.id}/revert`, { revision }))
async function rename(e: Event) {
  const input = e.target as HTMLInputElement
  const name = input.value.trim()
  if (!name || name === state.value!.name || !(await attempt(() => api('PATCH', `/books/${props.id}`, { name })))) input.value = state.value!.name
}
function openTab(name: string) { tabName.value = name; index = state.value!.tabs.findIndex(t => t.name === name) }
async function show(r: Revision) {
  marked.value = r.id
  const x = r.changes.find(c => c.tab === tab.value?.name) ?? r.changes.find(c => state.value!.tabs.some(t => t.name === c.tab))
  if (!x) return
  openTab(x.tab)
  pane.value = 'sheet'
  await nextTick()
  await grid.value?.show(x)
}
async function goBack(r: Revision) { history.value!.close(); await revert(r.id) }
const when = (t: number) => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
const who = { import: 'Start', claude: 'Claude', manual: 'You', undo: 'You' }
function closeMenu(e: Event) { (e.currentTarget as HTMLElement).closest('details')!.open = false }
</script>

<template>
  <div v-if="state && tab" class="shell" :data-pane="pane">
    <header class="topbar">
      <a class="btn quiet plain" href="#"><PixelSprite name="mark" :size="2" /> <span class="wide">Workbooks</span></a>
      <h1 class="sr">{{ state.name }}</h1>
      <input class="name" :value="state.name" aria-label="Workbook name" maxlength="120" @change="rename" @keydown.enter="($event.target as HTMLInputElement).blur()">
      <div class="end">
        <button class="btn quiet" :disabled="!canUndo" @click="revert(last!.id)">{{ last?.kind === 'undo' ? 'Redo' : 'Undo' }}</button>
        <button class="btn quiet wide" @click="history!.showModal()">History</button>
        <details class="menu">
          <summary class="btn"><span class="wide">Export</span><span class="narrow">More</span></summary>
          <div>
            <button class="narrow" @click="closeMenu($event); history!.showModal()">History</button>
            <a :href="`/api/books/${id}/export?format=xlsx`" @click="closeMenu">Export workbook as .xlsx</a>
            <a :href="`/api/books/${id}/export?format=csv&tab=${encodeURIComponent(tab.name)}`" @click="closeMenu">Export this tab as .csv</a>
          </div>
        </details>
      </div>
    </header>
    <main class="sheetpane">
      <Grid ref="grid" :book="id" :tab="tab" :version="state.version" :changes="changes" :locked="!!state.turn" @select="selection = $event" @error="error = $event" />
      <div class="tabbar" role="tablist" aria-label="Tabs">
        <button v-for="t in state.tabs" :key="t.name" class="tab" role="tab" :aria-selected="t.name === tab.name" @click="openTab(t.name)">{{ t.name }}</button>
      </div>
    </main>
    <Chat v-model:text="draft" :state="state" :selection="`${tab.name} ${rectName(selection)}`" :pending="pending" :open="pane === 'chat'" @send="send" @stop="stop" @show="show" @revert="revert" />
    <nav class="switch" aria-label="View">
      <button class="tab" :aria-current="pane === 'sheet'" @click="pane = 'sheet'">Sheet</button>
      <button class="tab" :aria-current="pane === 'chat'" @click="pane = 'chat'">Chat<span v-if="state.turn || news" role="status">{{ state.turn ? ': working' : ': Claude finished' }}</span></button>
    </nav>
    <dialog ref="history" aria-labelledby="history-title">
      <header><h2 id="history-title" class="rule">History</h2><button class="btn quiet" @click="history!.close()">Close</button></header>
      <ul class="versions">
        <li v-for="(r, i) in versions" :key="r.id">
          <div><strong>{{ r.label }}</strong><small>{{ who[r.kind] }}, {{ when(r.createdAt) }}</small></div>
          <button v-if="i < versions.length - 1" class="btn" :disabled="!canUndo" @click="goBack(r)">Go back to before this</button>
        </li>
      </ul>
    </dialog>
  </div>
  <main v-else class="desk"><p>{{ lost ? 'This workbook could not be opened. It may have been deleted, or Sheets is not running.' : 'Opening workbook' }}</p><a class="btn" href="#">Workbooks</a></main>
  <div v-if="error || (lost && state)" class="toast" role="alert">
    <span>{{ error || 'Connection to Sheets was lost. Trying again.' }}</span>
    <button v-if="error" class="btn quiet" @click="error = ''">Dismiss</button>
  </div>
</template>
