<script setup lang="ts">
import { ref, useTemplateRef } from 'vue'
import type { SessionState } from '../../shared/types.ts'
import { api } from './api.ts'
import { t } from './lang.ts'
import { login } from './login.ts'
import { setSession, tellWindows } from './session.ts'

const dialog = useTemplateRef('dialog')
/** Whether there are administrators from before, and then only one of them can turn it on. Null until known. */
const known = ref<boolean | null>(null)
const name = ref('')
const password = ref('')
const busy = ref(false)
const error = ref('')

function clear() { name.value = ''; password.value = ''; error.value = ''; known.value = null }
async function attempt(fn: () => Promise<void>) {
  error.value = ''
  busy.value = true
  try { await fn() } catch (e) { error.value = (e as Error).message }
  busy.value = false
}
function open() {
  clear()
  dialog.value!.showModal()
  void attempt(async () => { known.value = (await api<{ known: boolean }>('GET', '/team')).known })
}
const turnOn = () => attempt(async () => { setSession(await api<SessionState>('POST', '/team', { name: name.value, password: password.value })); tellWindows() })
</script>

<template>
  <!-- Only at the computer that runs the app. -->
  <button v-if="login?.local" type="button" class="btn quiet" @click="open">{{ t.team.turnOn }}</button>
  <dialog ref="dialog" aria-labelledby="team-on-title" @close="clear">
    <header><h2 id="team-on-title" class="rule">{{ t.team.turnOn }}</h2><button type="button" class="btn quiet" @click="dialog!.close()">{{ t.close }}</button></header>
    <form class="body signin" @submit.prevent="turnOn">
      <p>{{ t.team.turnOnIntro }}</p>
      <p>{{ t.team.turnOnEnds }}</p>
      <p v-if="error" class="notice" role="alert">{{ error }}</p>
      <template v-if="known !== null">
        <p v-if="known">{{ t.team.turnOnKnown }}</p>
        <label>{{ t.team.name }}<input v-model="name" class="field" autocomplete="username" maxlength="40" required></label>
        <label>{{ known ? t.team.password : t.team.newPassword }}<input v-model="password" class="field" type="password" :autocomplete="known ? 'current-password' : 'new-password'" :minlength="known ? undefined : 10" maxlength="200" required :aria-describedby="known ? undefined : 'team-on-note'"></label>
        <p v-if="!known" id="team-on-note" class="hint">{{ t.team.passwordNote }}</p>
        <div class="choices"><button class="btn primary" :disabled="busy || !name.trim()">{{ t.team.turnOn }}</button></div>
      </template>
    </form>
  </dialog>
</template>
