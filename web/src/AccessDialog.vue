<script setup lang="ts">
import { ref, useTemplateRef } from 'vue'
import type { AccessState, Role } from '../../shared/types.ts'
import { api } from './api.ts'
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
function open() { state.value = null; dialog.value!.showModal(); void attempt(load) }
defineExpose({ open, close: () => dialog.value?.close() })
</script>

<template>
  <dialog ref="dialog" aria-labelledby="access-title">
    <header><h2 id="access-title" class="rule">{{ t.team.accessTitle }}</h2><button type="button" class="btn quiet" @click="dialog!.close()">{{ t.close }}</button></header>
    <div class="body">
      <p v-if="error" class="notice" role="alert">{{ error }}</p>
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
