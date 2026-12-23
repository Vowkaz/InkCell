<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { api } from './api.ts'
import { t } from './lang.ts'

interface Login { status: 'ready' | 'signed-out' | 'missing'; local: boolean; signIn: 'none' | 'waiting' | 'done' | 'failed'; url?: string }
/** The answer that failed for lack of a sign-in, if it is the last one. Claude Code may only find that out when asked. */
const props = defineProps<{ refused?: number }>()

const login = ref<Login>({ status: 'ready', local: false, signIn: 'none' })
const refused = ref(false)
const url = ref('')
const code = ref('')
const busy = ref(false)
const done = ref(false)
const error = ref('')
const root = useTemplateRef('root')
const link = useTemplateRef('link')
const needed = computed(() => login.value.status !== 'ready' || refused.value)
let timer: number | undefined
let latest = 0
let gone = false

async function check() {
  clearTimeout(timer)
  const mine = ++latest
  let now = login.value
  try { now = await api<Login>('GET', '/login') } catch { /* the page reports its own errors */ }
  if (gone || mine !== latest) return
  const focused = root.value!.contains(document.activeElement)
  login.value = now
  if (now.signIn === 'waiting') {
    url.value = now.url ?? ''
    timer = window.setTimeout(check, 2000)
  } else if (url.value) {
    url.value = code.value = ''
    if (now.signIn === 'done' && now.status === 'ready') {
      done.value = true
      refused.value = false
      error.value = ''
      window.setTimeout(() => { done.value = false }, 10_000)
    } else if (now.signIn === 'failed') error.value ||= t.value.loginFailed
    await nextTick()
    // What had the focus is gone with the form.
    if (focused && !gone) root.value!.focus()
  }
}
async function attempt(fn: () => Promise<unknown>) {
  error.value = ''
  busy.value = true
  let failed = ''
  try { await fn() } catch (e) { failed = (e as Error).message }
  if (gone) return
  error.value = failed
  await check()
  busy.value = false
}
async function start() {
  await attempt(() => api('POST', '/login'))
  await nextTick()
  link.value?.focus()
}
const send = () => attempt(() => api('POST', '/login/code', { code: code.value.trim() }))
const cancel = () => attempt(() => api('DELETE', '/login'))
const again = () => { refused.value = false; error.value = ''; void check() }

onMounted(check)
onBeforeUnmount(() => { gone = true; clearTimeout(timer) })
watch(() => props.refused, id => { refused.value = !!id; if (id) { done.value = false; void check() } })
// The conversation is read from the bottom, where this sits.
watch([url, needed, error], async () => { await nextTick(); if (root.value?.closest('.talk')) root.value.scrollIntoView({ block: 'nearest' }) })
</script>

<template>
  <div ref="root" class="login" tabindex="-1">
    <form v-if="url" class="signin" @submit.prevent="send">
      <p role="status">{{ t.loginWaiting }}</p>
      <p><a ref="link" :href="url" target="_blank" rel="noopener noreferrer">{{ t.loginLink }}</a></p>
      <label>{{ t.loginCode }}<input v-model="code" class="field" autocomplete="off" spellcheck="false" maxlength="2000"></label>
      <p v-if="error" class="notice" role="alert">{{ error }}</p>
      <div class="buttons"><button type="button" class="btn" @click="cancel">{{ t.cancel }}</button><button class="btn primary" :disabled="busy || !code.trim()">{{ t.loginSend }}</button></div>
    </form>
    <div v-else-if="needed" class="signin">
      <p class="notice" role="alert">{{ error || (login.status === 'missing' ? t.loginMissing : login.local ? t.loginNeeded : t.loginOut) }}</p>
      <div class="buttons">
        <button v-if="login.status !== 'missing' && login.local" type="button" class="btn primary" :disabled="busy" @click="start">{{ t.loginStart }}</button>
        <button type="button" class="btn quiet" :disabled="busy" @click="again">{{ t.checkAgain }}</button>
      </div>
    </div>
    <p v-else-if="done" role="status">{{ t.loginDone }}</p>
  </div>
</template>
