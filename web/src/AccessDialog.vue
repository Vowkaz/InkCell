<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'
import type { AccessState, LinkRole, Role } from '../../shared/types.ts'
import { api } from './api.ts'
import { copyText } from './clipboard.ts'
import { t } from './lang.ts'

const props = defineProps<{ book: number }>()
const dialog = useTemplateRef('dialog')
const state = ref<AccessState | null>(null)
const busy = ref(false)
const error = ref('')

async function attempt(fn: () => Promise<unknown>) {
  error.value = ''
  busy.value = true
  try { await fn() } catch (e) { error.value = (e as Error).message }
  busy.value = false
}
const load = async () => { state.value = await api<AccessState>('GET', `/books/${props.book}/access`) }
const set = (account: number | 'team', e: Event) => {
  const select = e.target as HTMLSelectElement
  return attempt(async () => {
    // What did not work goes back to how it is.
    try { await api('PUT', `/books/${props.book}/access`, { account, role: (select.value || null) as Role | null }) } finally { await load() }
  })
}
const link = computed(() => (state.value?.link ? `${location.origin}/#link-${state.value.link.code}` : ''))
/** The address of this computer means nothing on another one. */
const onlyHere = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
const copied = ref(false)
const setLink = (role: LinkRole | null, renew = false) => attempt(async () => { try { await api('PUT', `/books/${props.book}/link`, { role, renew }) } finally { await load() } })
async function copy() {
  try { await copyText(link.value); copied.value = true; setTimeout(() => { copied.value = false }, 1500) } catch (e) { error.value = t.value.noCopy((e as Error).message) }
}
function open() { state.value = null; dialog.value!.showModal(); void attempt(load) }
defineExpose({ open, close: () => dialog.value?.close() })
</script>

<template>
  <dialog ref="dialog" aria-labelledby="access-title">
    <header><h2 id="access-title" class="rule">{{ t.team.accessTitle }}</h2><button type="button" class="btn quiet" @click="dialog!.close()">{{ t.close }}</button></header>
    <div class="body">
      <p v-if="error" class="notice" role="alert">{{ error }}</p>
      <template v-if="state">
        <template v-if="state.link">
          <label for="book-link">{{ t.shareLink }}</label>
          <div class="sharelink"><input id="book-link" class="field" readonly :value="link" @focus="($event.target as HTMLInputElement).select()"><button type="button" class="btn" @click="copy">{{ copied ? t.copied : t.shareCopy }}</button></div>
          <p v-if="onlyHere" class="notice">{{ t.team.linkHere }}</p>
          <label>{{ t.team.linkRole }}<select class="field" :disabled="busy" :value="state.link.role" @change="setLink(($event.target as HTMLSelectElement).value as LinkRole)"><option value="read">{{ t.team.read }}</option><option value="edit">{{ t.team.edit }}</option></select></label>
          <p class="hint">{{ t.team.linkKeeps }}</p>
          <div class="choices"><button type="button" class="btn" :disabled="busy" @click="setLink(state.link.role, true)">{{ t.shareRenew }}</button><button type="button" class="btn danger" :disabled="busy" @click="setLink(null)">{{ t.team.linkEnd }}</button></div>
        </template>
        <template v-else>
          <p>{{ t.team.linkIntro }}</p>
          <div class="choices"><button type="button" class="btn primary" :disabled="busy" @click="setLink('edit')">{{ t.team.linkMake }}</button></div>
        </template>
      </template>
      <p class="hint">{{ t.team.accessNote }}</p>
    </div>
    <ul v-if="state" class="versions">
      <li>
        <div><strong id="access-team">{{ t.team.everyone }}</strong></div>
        <select class="field" aria-labelledby="access-team" :disabled="busy" :value="state.team ?? ''" @change="set('team', $event)"><option value="">{{ t.team.none }}</option><option value="read">{{ t.team.read }}</option><option value="edit">{{ t.team.edit }}</option></select>
      </li>
      <li v-for="a in state.accounts" :key="a.id">
        <div><strong :id="`access-${a.id}`">{{ a.name }}</strong><small>{{ a.admin ? t.team.adminAll : a.kind === 'agent' ? t.team.agent : t.team.person }}</small></div>
        <select v-if="!a.admin" class="field" :aria-labelledby="`access-${a.id}`" :disabled="busy" :value="a.role ?? ''" @change="set(a.id, $event)"><option value="">{{ t.team.none }}</option><option value="read">{{ t.team.read }}</option><option value="edit">{{ t.team.edit }}</option><option v-if="a.kind === 'person'" value="manage">{{ t.team.manage }}</option></select>
      </li>
    </ul>
  </dialog>
</template>
