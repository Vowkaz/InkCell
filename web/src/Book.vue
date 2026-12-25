<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { rectName } from '../../shared/a1.ts'
import type { BookInfo, BookState, Person, Rect, Revision, Role, ServerEvent } from '../../shared/types.ts'
import AccessDialog from './AccessDialog.vue'
import { api } from './api.ts'
import Chat from './Chat.vue'
import Grid from './Grid.vue'
import LangButton from './LangButton.vue'
import { fromServer, personName, t, when } from './lang.ts'
import { guest } from './login.ts'
import { browserKey, myId, myName, tabKey } from './me.ts'
import MyAccount from './MyAccount.vue'
import NameButton from './NameButton.vue'
import People from './People.vue'
import PixelSprite from './PixelSprite.vue'
import { account, loadSession, team } from './session.ts'
import Stats from './Stats.vue'
import ThemeButton from './ThemeButton.vue'

const props = defineProps<{ id: number }>()
const state = ref<BookState | null>(null)
const tabName = ref('')
const selection = ref<Rect>({ r1: 0, c1: 0, r2: 0, c2: 0 })
const marked = ref<number | null>(null)
const draft = ref('')
const pdfs = ref<File[]>([])
const dropping = ref(false)
const pending = ref(false)
const error = ref('')
const lost = ref(false)
/** On a narrow screen only one of the two shows at a time. */
const pane = ref<'sheet' | 'chat'>('sheet')
const news = ref(false)
/** The others with this workbook open. */
const people = ref<Person[]>([])
const mine = ref(0)
const others = computed(() => people.value.filter(p => p.n !== mine.value))
/** Going back to before this revision also takes away what other people did. */
const risky = ref<{ revision: number; seen: number; who: string } | null>(null)
/** What the account can do here, in team mode. */
const role = ref<Role | null>(null)
const readonly = computed(() => role.value === 'read')
const access = useTemplateRef('access')
watch(role, r => { if (r !== 'manage') access.value?.close() })
const sure = useTemplateRef('sure')
const grid = useTemplateRef('grid')
const history = useTemplateRef('history')

const tab = computed(() => state.value?.tabs.find(x => x.name === tabName.value) ?? state.value?.tabs[0])
const last = computed(() => state.value?.revisions.at(-1))
const canUndo = computed(() => !!state.value && state.value.revisions.length > 1 && !state.value.turn && !pending.value && !readonly.value)
const changes = computed(() => (state.value?.turn ? [] : state.value?.revisions.find(r => r.id === marked.value)?.changes ?? []))
const versions = computed(() => [...(state.value?.revisions ?? [])].reverse())

watch(() => last.value?.id, () => { marked.value = last.value?.kind === 'claude' ? last.value.id : null })
watch(() => !!state.value?.turn, (on, was) => { news.value = was && !on && pane.value === 'sheet' })
watch(pane, () => { news.value = false })
watch(() => state.value?.name, n => { document.title = n ? `${n} - InkCell` : 'InkCell' }, { immediate: true })

let source: EventSource
let index = 0
onMounted(() => {
  source = new EventSource(`/api/books/${props.id}/events?${new URLSearchParams({ tab: tabKey, key: browserKey, name: myName.value })}`)
  source.onmessage = m => {
    lost.value = false
    const e = JSON.parse(m.data) as ServerEvent
    if (e.type === 'people') { people.value = e.people; return }
    // Also after a lost connection, when the server only has what it was told at first.
    if (e.type === 'you') { mine.value = e.n; myId.value = e.id; tell(); return }
    if (e.type === 'role') { role.value = e.role; return }
    if (e.type === 'gone') { source.close(); state.value = null; lost.value = true; return }
    if (e.type === 'state') state.value = e.state
    else if (!state.value?.turn) return
    else state.value.turn.phase = e.phase
    // Follow a renamed tab by position; fall back to the first if it is gone.
    const tabs = state.value!.tabs
    if (!tabs.some(t => t.name === tabName.value)) tabName.value = (tabs[index] ?? tabs[0]).name
    index = tabs.findIndex(t => t.name === tabName.value)
  }
  // The mode may have changed while the connection was down, and with it what this page can do.
  source.onopen = () => { if (team.value) void loadSession() }
  source.onerror = () => {
    lost.value = true
    people.value = []
    // It will not try again, so the reason matters: the link may have been changed, or the access taken away.
    if (source.readyState === EventSource.CLOSED) api<BookInfo[]>('GET', '/books').then(all => { if (!all.some(b => b.id === props.id)) { state.value = null; error.value = '' } }).catch(e => { error.value = (e as Error).message })
  }
  beat = setInterval(tell, 30_000)
})
onUnmounted(() => { source.close(); clearInterval(beat); clearTimeout(soon) })

let beat: ReturnType<typeof setInterval>, soon: ReturnType<typeof setTimeout> | undefined
/** Tells the others the name and the place of this person. A failure is left for the next time. */
function tell() {
  clearTimeout(soon)
  soon = undefined
  if (!tab.value) return
  void api('POST', `/books/${props.id}/presence`, { name: myName.value, at: { tab: tab.value.name, range: selection.value } }).catch(() => {})
}
// Dragging changes the selection many times a second.
watch([selection, () => tab.value?.name, myName], () => { soon ??= setTimeout(tell, 150) })

async function attempt(fn: () => Promise<unknown>) {
  error.value = ''
  pending.value = true
  try { await fn(); return true } catch (e) { error.value = (e as Error).message; return false } finally { pending.value = false }
}
async function send(text: string, model: string, withSelection: boolean, web: boolean) {
  const at = withSelection && tab.value && { selection: { tab: tab.value.name, range: selection.value } }
  const ok = await attempt(() => {
    if (!pdfs.value.length) return api('POST', `/books/${props.id}/messages`, { text, model, web, ...at })
    const form = new FormData()
    form.append('text', text)
    form.append('model', model)
    if (at) form.append('selection', JSON.stringify(at.selection))
    for (const f of pdfs.value) form.append('file', f)
    return api('POST', `/books/${props.id}/pdfs`, form)
  })
  if (ok) { draft.value = ''; pdfs.value = [] }
}
const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files')
function over(e: DragEvent) { if (hasFiles(e)) { e.preventDefault(); dropping.value = true } }
function drop(e: DragEvent) {
  if (!hasFiles(e)) return
  e.preventDefault()
  dropping.value = false
  const files = [...e.dataTransfer!.files]
  error.value = guest.value ? (team.value ? t.value.team.noPdfs : t.value.server.ownerOnly) : files.every(f => /\.pdf$/i.test(f.name)) ? '' : t.value.onlyPdfs
  if (error.value) return
  pdfs.value = [...pdfs.value, ...files]
  pane.value = 'chat'
}
const goOn = () => attempt(() => api('POST', `/books/${props.id}/continue`, {}))
const stop = () => attempt(() => api('POST', `/books/${props.id}/cancel`, {}))
const undoTo = (revision: number, seen: number) => attempt(() => api('POST', `/books/${props.id}/revert`, { revision, seen }))
/** Who made a change, or null for this person. What has no name came from before people had one, or from a program, and is the owner's. */
function other(r: Revision) {
  if (r.author) return r.author.id === myId.value ? null : personName(r.author)
  return guest.value || team.value ? t.value.someone : null
}
/** Asks first when other people's changes would go away too. */
async function revert(revision: number) {
  const seen = last.value!.id
  const names = new Set(state.value!.revisions.flatMap(r => (r.id >= revision ? other(r) ?? [] : [])))
  if (!names.size) return void await undoTo(revision, seen)
  risky.value = { revision, seen, who: new Intl.ListFormat(t.value.locale).format(names) }
  sure.value!.showModal()
}
async function undoAnyway() { sure.value!.close(); await undoTo(risky.value!.revision, risky.value!.seen) }
function whose(r: Revision) {
  const name = other(r)
  if (r.kind === 'claude') return name && r.author ? t.value.claudeFor(name) : t.value.who.claude
  if (r.kind === 'import') return name && r.author ? `${t.value.who.import}, ${name}` : t.value.who.import
  return name ?? t.value.who[r.kind]
}
/** Goes to where someone is. */
async function follow(p: Person) {
  if (!p.at || !state.value!.tabs.some(x => x.name === p.at!.tab)) return
  openTab(p.at.tab)
  pane.value = 'sheet'
  await nextTick()
  await grid.value?.visit(p.at.range)
}
/** Kept apart, or a change by someone else would clear a name being typed. */
const bookName = ref('')
watch(() => state.value?.name, n => { bookName.value = n ?? '' })
async function rename(e: Event) {
  const input = e.target as HTMLInputElement
  const name = input.value.trim()
  if (!name || name === state.value!.name || !(await attempt(() => api('PATCH', `/books/${props.id}`, { name })))) bookName.value = state.value!.name
}
function openTab(name: string) { tabName.value = name; index = state.value!.tabs.findIndex(t => t.name === name) }
async function show(r: Revision, chart = false) {
  marked.value = r.id
  const list = r.changes.filter(c => (c.chart !== undefined) === chart)
  const x = list.find(c => c.tab === tab.value?.name) ?? list.find(c => state.value!.tabs.some(t => t.name === c.tab))
  if (!x) return
  openTab(x.tab)
  pane.value = 'sheet'
  await nextTick()
  await grid.value?.show(x)
}
async function goBack(r: Revision) { history.value!.close(); await revert(r.id) }
function closeMenu(e: Event) { (e.currentTarget as HTMLElement).closest('details')!.open = false }
</script>

<template>
  <div v-if="state && tab" class="shell" :class="{ dropping }" :data-pane="pane" @dragover="over" @dragleave.self="dropping = false" @drop="drop">
    <header class="topbar">
      <a class="btn quiet plain" href="#"><PixelSprite name="mark" :size="2" /> <span class="wide">{{ t.workbooks }}</span></a>
      <h1 class="sr">{{ state.name }}</h1>
      <input class="name" v-model="bookName" :aria-label="t.bookName" :readonly="readonly" maxlength="120" @change="rename" @keydown.enter="($event.target as HTMLInputElement).blur()">
      <People :people="others" @go="follow" />
      <div class="end">
        <button class="btn quiet" :disabled="!canUndo" @click="revert(last!.id)">{{ last?.kind === 'undo' ? t.redo : t.undo }}</button>
        <button v-if="role === 'manage'" class="btn quiet wide" @click="access!.open()">{{ t.team.accessButton }}</button>
        <button class="btn quiet wide" @click="history!.showModal()">{{ t.history }}</button>
        <details class="menu">
          <summary class="btn"><span class="wide">{{ t.export }}</span><span class="narrow">{{ t.more }}</span></summary>
          <div>
            <button class="narrow" @click="closeMenu($event); history!.showModal()">{{ t.history }}</button>
            <button v-if="role === 'manage'" class="narrow" @click="closeMenu($event); access!.open()">{{ t.team.accessButton }}</button>
            <MyAccount v-if="account" class="narrow" />
            <NameButton v-else class="narrow" @click="closeMenu" />
            <LangButton class="narrow" />
            <ThemeButton class="narrow" />
            <a :href="`/api/books/${id}/export?format=xlsx`" @click="closeMenu">{{ t.exportXlsx }}</a>
            <a :href="`/api/books/${id}/export?format=csv&tab=${encodeURIComponent(tab.name)}`" @click="closeMenu">{{ t.exportCsv }}</a>
          </div>
        </details>
      </div>
    </header>
    <main class="sheetpane">
      <Grid ref="grid" :book="id" :tab="tab" :version="state.version" :changes="changes" :locked="!!state.turn" :readonly="readonly" :people="others" @select="selection = $event" @error="error = $event" />
      <div class="sheetfoot">
        <div class="tabbar" role="tablist" :aria-label="t.tabs">
          <button v-for="x in state.tabs" :key="x.name" class="tab" role="tab" :aria-selected="x.name === tab.name" @click="openTab(x.name)">{{ x.name }}</button>
        </div>
        <Stats :book="id" :tab="tab" :version="state.version" :selection="selection" @error="error = $event" />
      </div>
    </main>
    <Chat v-model:text="draft" v-model:pdfs="pdfs" :state="state" :selection="`${tab.name} ${rectName(selection)}`" :pending="pending" :open="pane === 'chat'" :readonly="readonly" @send="send" @stop="stop" @show="show" @revert="revert" @go-on="goOn" />
    <nav class="switch" :aria-label="t.view">
      <button class="tab" :aria-current="pane === 'sheet'" @click="pane = 'sheet'">{{ t.sheet }}</button>
      <button class="tab" :aria-current="pane === 'chat'" @click="pane = 'chat'">{{ t.chat }}<span v-if="state.turn || news" role="status">{{ state.turn ? t.working : t.finished }}</span></button>
    </nav>
    <AccessDialog v-if="role" ref="access" :book="id" />
    <dialog ref="sure" aria-labelledby="sure-title">
      <header><h2 id="sure-title" class="rule">{{ t.othersTitle }}</h2></header>
      <div class="body">
        <p>{{ t.othersBody(risky?.who ?? '') }}</p>
        <div class="choices"><button class="btn" @click="sure!.close()">{{ t.cancel }}</button><button class="btn danger" @click="undoAnyway">{{ t.othersYes }}</button></div>
      </div>
    </dialog>
    <dialog ref="history" aria-labelledby="history-title">
      <header><h2 id="history-title" class="rule">{{ t.history }}</h2><button class="btn quiet" @click="history!.close()">{{ t.close }}</button></header>
      <ul class="versions">
        <li v-for="(r, i) in versions" :key="r.id">
          <div><strong>{{ r.kind === 'claude' ? r.label : fromServer(r.label) }}</strong><small>{{ whose(r) }}, {{ when(r.createdAt) }}</small></div>
          <button v-if="i < versions.length - 1" class="btn" :disabled="!canUndo" @click="goBack(r)">{{ t.back }}</button>
        </li>
      </ul>
    </dialog>
  </div>
  <main v-else class="desk"><p>{{ lost ? (team ? t.team.lostBook : t.lostBook) : t.opening }}</p><a class="btn" href="#">{{ t.workbooks }}</a></main>
  <div v-if="error || (lost && state)" class="toast" role="alert">
    <span>{{ error || t.lostConnection }}</span>
    <button v-if="error" class="btn quiet" @click="error = ''">{{ t.dismiss }}</button>
  </div>
</template>
