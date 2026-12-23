<script setup lang="ts">
import { onMounted, ref, useTemplateRef } from 'vue'
import type { BookInfo } from '../../shared/types.ts'
import { api } from './api.ts'
import LangButton from './LangButton.vue'
import { t, when } from './lang.ts'
import LoginNotice from './LoginNotice.vue'
import PixelScape from './PixelScape.vue'
import ThemeButton from './ThemeButton.vue'

const books = ref<BookInfo[] | null>(null)
const error = ref('')
const busy = ref(false)
const dropping = ref(false)
const doomed = ref<BookInfo | null>(null)
const picker = useTemplateRef('picker')
const confirm = useTemplateRef('confirm')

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
function pick(e: Event) {
  const input = e.target as HTMLInputElement
  void open(input.files?.[0])
  input.value = ''
}
function drop(e: DragEvent) { dropping.value = false; void open(e.dataTransfer?.files[0]) }
function askDelete(b: BookInfo) { doomed.value = b; confirm.value!.showModal() }
async function remove() {
  confirm.value!.close()
  await attempt(async () => { await api('DELETE', `/books/${doomed.value!.id}`); books.value = await api<BookInfo[]>('GET', '/books') })
}
onMounted(() => { document.title = 'Sheets'; void load() })
</script>

<template>
  <main class="home" :class="{ dropping }" @dragover.prevent="dropping = true" @dragleave.self="dropping = false" @drop.prevent="drop">
    <h1 class="sr">Sheets</h1>
    <PixelScape />
    <div class="desk">
      <div class="intro">
        <p>{{ t.pitch }}</p>
        <div class="actions">
          <button class="btn primary" :disabled="busy" @click="create">{{ t.create }}</button>
          <button class="btn" :disabled="busy" @click="picker!.click()">{{ t.open }}</button>
          <div class="settings"><ThemeButton class="btn quiet" /><LangButton class="btn quiet" /></div>
          <input ref="picker" type="file" accept=".xlsx,.csv,.tsv,.txt" hidden @change="pick">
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
          <button class="btn quiet" :aria-label="t.deleteOf(b.name)" @click="askDelete(b)">{{ t.delete }}</button>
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
  </main>
</template>
