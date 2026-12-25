<script setup lang="ts">
import { encode } from 'uqr'
import { computed, onMounted, ref, useTemplateRef } from 'vue'
import type { ShareState } from '../../shared/types.ts'
import { api } from './api.ts'
import { copyText } from './clipboard.ts'
import { t } from './lang.ts'
import { login } from './login.ts'

const dialog = useTemplateRef('dialog')
const state = ref<ShareState>({ on: false })
const chosen = ref('')
const busy = ref(false)
const error = ref('')
const copied = ref(false)

const addresses = computed(() => (state.value.on ? state.value.addresses : []))
const address = computed(() => addresses.value.find(a => a.ip === chosen.value) ?? addresses.value[0])
const link = computed(() => (state.value.on && address.value ? `http://${address.value.ip}:${state.value.port}/join/${state.value.key}` : ''))
/** The dark squares of the code, as one path, with the empty margin a reader needs. */
const code = computed(() => {
  if (!link.value) return null
  const { data, size } = encode(link.value, { border: 4 })
  return { size, path: data.flatMap((row, y) => row.flatMap((on, x) => (on ? [`M${x} ${y}h1v1h-1z`] : []))).join('') }
})

async function call(method: string) {
  error.value = ''
  busy.value = true
  try { state.value = await api<ShareState>(method, '/share') } catch (e) { error.value = (e as Error).message }
  busy.value = false
}
function open() { dialog.value!.showModal(); void call('GET') }
async function copy() {
  try { await copyText(link.value); copied.value = true; setTimeout(() => { copied.value = false }, 1500) } catch (e) { error.value = t.value.noCopy((e as Error).message) }
}
onMounted(() => { if (['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) void api<ShareState>('GET', '/share').then(s => { state.value = s }, () => {}) })
</script>

<template>
  <!-- Only the computer that runs the app can open it to others. -->
  <button v-if="login?.local" type="button" class="btn quiet" @click="open">{{ state.on ? t.shareOn : t.share }}</button>
  <dialog ref="dialog" aria-labelledby="share-title">
    <header><h2 id="share-title" class="rule">{{ t.shareTitle }}</h2><button type="button" class="btn quiet" @click="dialog!.close()">{{ t.close }}</button></header>
    <div class="body">
      <p v-if="error" class="notice" role="alert">{{ error }}</p>
      <template v-if="!state.on">
        <p>{{ t.shareIntro }}</p>
        <p>{{ t.shareLimits }}</p>
        <div class="choices"><button type="button" class="btn primary" :disabled="busy" @click="call('POST')">{{ t.shareStart }}</button></div>
      </template>
      <template v-else>
        <template v-if="address && code">
          <label v-if="addresses.length > 1" class="where">{{ t.shareWhere }}
            <select class="field" :value="address.ip" @change="chosen = ($event.target as HTMLSelectElement).value"><option v-for="a in addresses" :key="a.ip" :value="a.ip">{{ a.kind === 'tailscale' ? t.shareTailscale : t.shareNetwork }} ({{ a.ip }})</option></select>
          </label>
          <label for="share-link">{{ t.shareLink }}</label>
          <div class="sharelink"><input id="share-link" class="field" readonly :value="link" @focus="($event.target as HTMLInputElement).select()"><button type="button" class="btn" @click="copy">{{ copied ? t.copied : t.shareCopy }}</button></div>
          <svg class="qr" role="img" :aria-label="t.shareCode" :viewBox="`0 0 ${code.size} ${code.size}`" shape-rendering="crispEdges"><path :d="code.path" /></svg>
          <p class="hint">{{ address.kind === 'tailscale' ? t.sharePrivate : t.shareOpen }}</p>
          <p class="hint">{{ t.shareTrouble(state.port) }}</p>
        </template>
        <p v-else class="notice">{{ t.shareNowhere }}</p>
        <p class="hint">{{ t.shareLimits }}</p>
        <div class="choices"><button type="button" class="btn" :disabled="busy" :title="t.shareRenewHint" @click="call('PUT')">{{ t.shareRenew }}</button><button type="button" class="btn danger" :disabled="busy" @click="call('DELETE')">{{ t.shareStop }}</button></div>
      </template>
    </div>
  </dialog>
</template>
