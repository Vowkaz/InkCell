<script setup lang="ts">
import { onMounted, ref, useTemplateRef } from 'vue'
import type { BookInfo } from '../../shared/types.ts'
import { api } from './api.ts'
import { t, when } from './lang.ts'
import { guest } from './login.ts'
import LoginNotice from './LoginNotice.vue'
import PixelScape from './PixelScape.vue'
import { team } from './session.ts'

const books = ref<BookInfo[] | null>(null)
const error = ref('')
const busy = ref(false)
const dropping = ref(false)
/** PDFs waiting for the person to say what to make of them. */
const pdfs = ref<File[]>([])
const wish = ref('')
const doomed = ref<BookInfo | null>(null)
const picker = useTemplateRef('picker')
const confirm = useTemplateRef('confirm')
const build = useTemplateRef('build')
const wishBox = useTemplateRef('wishBox')

async function attempt(fn: () => Promise<void>) {
  error.value = ''
  busy.value = true
  try { await fn() } catch (e) { error.value = (e as Error).message } finally { busy.value = false }
}
const load = () => attempt(async () => { books.value = await api<BookInfo[]>('GET', '/books') })
const go = (id: number) => { location.hash = `book-${id}` }
const create = () => attempt(async () => go((await api<{ id: number }>('POST', '/books', { name: t.value.untitled })).id))
const open = (file?: File | null) => file && attempt(async () => {
  const form = new FormData()
  form.append('file', file)
  go((await api<{ id: number }>('POST', '/import', form)).id)
})
const isPdf = (f: File) => /\.pdf$/i.test(f.name)
function take(files: File[]) {
  if (guest.value && files.some(isPdf)) { error.value = team.value ? t.value.team.noPdfs : t.value.server.ownerOnly; return }
  if (!files.some(isPdf)) return void open(files[0])
  error.value = files.every(isPdf) ? '' : t.value.pdfMixed
  if (error.value) return
  pdfs.value = files
  build.value!.showModal()
  wishBox.value!.focus()
}
/** The model last chosen in the conversation. */
const model = () => { try { return localStorage.getItem('model') } catch { return null } }
async function fromPdfs() {
  if (!wish.value.trim() || busy.value) return
  build.value!.close()
  await attempt(async () => {
    const form = new FormData()
    form.append('name', pdfs.value.length === 1 ? pdfs.value[0].name.replace(/\.pdf$/i, '').slice(0, 120).trim() || t.value.untitled : t.value.pdfName(pdfs.value.length))
    form.append('text', wish.value.trim())
    const chosen = model()
    if (chosen && ['sonnet', 'opus', 'haiku'].includes(chosen)) form.append('model', chosen)
    for (const f of pdfs.value) form.append('file', f)
    go((await api<{ id: number }>('POST', '/pdfs', form)).id)
  })
}
function pick(e: Event) {
  const input = e.target as HTMLInputElement
  take([...(input.files ?? [])])
  input.value = ''
}
function drop(e: DragEvent) { dropping.value = false; if (!build.value!.open) take([...(e.dataTransfer?.files ?? [])]) }
function askDelete(b: BookInfo) { doomed.value = b; confirm.value!.showModal() }
async function remove() {
  confirm.value!.close()
  await attempt(async () => { await api('DELETE', `/books/${doomed.value!.id}`); books.value = await api<BookInfo[]>('GET', '/books') })
}
onMounted(() => { document.title = 'InkCell'; void load() })
</script>

<template>
  <main class="home" :class="{ dropping }" @dragover.prevent="dropping = true" @dragleave.self="dropping = false" @drop.prevent="drop">
    <h1 class="sr">InkCell</h1>
    <PixelScape />
    <div class="desk">
      <div class="intro">
        <p>{{ t.pitch }}</p>
        <div class="actions">
          <button class="btn primary" :disabled="busy" @click="create">{{ t.create }}</button>
          <button class="btn" :disabled="busy" @click="picker!.click()">{{ guest ? t.openGuest : t.open }}</button>
          <input ref="picker" type="file" multiple :accept="guest ? '.xlsx,.csv,.tsv,.txt' : '.xlsx,.csv,.tsv,.txt,.pdf'" hidden @change="pick">
        </div>
      </div>
      <LoginNotice />
      <p v-if="error" class="notice" role="alert">{{ error }}</p>
      <h2 v-if="books" class="rule">{{ t.workbooks }}</h2>
      <ul v-if="books?.length" class="booklist">
        <li v-for="b in books" :key="b.id">
          <a :href="`#book-${b.id}`">{{ b.name }}</a>
          <span class="dots" aria-hidden="true">{{ '.'.repeat(200) }}</span>
          <time>{{ when(b.updatedAt) }}</time>
          <button v-if="!guest" class="btn quiet" :aria-label="t.deleteOf(b.name)" @click="askDelete(b)">{{ t.delete }}</button>
        </li>
      </ul>
      <p v-else-if="books">{{ t.none }}</p>
    </div>
    <dialog ref="confirm" aria-labelledby="del-title">
      <header><h2 id="del-title" class="rule">{{ t.deleteTitle }}</h2></header>
      <div class="body">
        <p>{{ t.deleteBody(doomed?.name ?? '') }}</p>
        <div class="choices"><button class="btn" @click="confirm!.close()">{{ t.keep }}</button><button class="btn danger" @click="remove">{{ t.deleteYes }}</button></div>
      </div>
    </dialog>
    <dialog ref="build" aria-labelledby="pdf-title">
      <header><h2 id="pdf-title" class="rule">{{ t.pdfTitle }}</h2></header>
      <form class="body frompdf" @submit.prevent="fromPdfs">
        <ul class="steps" :aria-label="t.pdfList"><li v-for="(f, i) in pdfs" :key="i">{{ f.name }}</li></ul>
        <label for="pdf-wish">{{ t.pdfWish }}</label>
        <textarea id="pdf-wish" ref="wishBox" v-model="wish" class="field" rows="3" />
        <div class="examples"><button v-for="s in t.pdfIdeas" :key="s" type="button" @click="wish = s; wishBox!.focus()">{{ s }}</button></div>
        <p>{{ t.pdfNote }}</p>
        <div class="choices"><button type="button" class="btn" @click="build!.close()">{{ t.cancel }}</button><button class="btn primary" :disabled="!wish.trim()">{{ t.pdfBuild }}</button></div>
      </form>
    </dialog>
  </main>
</template>
