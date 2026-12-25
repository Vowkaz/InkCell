<script setup lang="ts">
import { onMounted, ref } from 'vue'
import type { SessionState } from '../../shared/types.ts'
import { api } from './api.ts'
import { t } from './lang.ts'
import PixelScape from './PixelScape.vue'
import { account, loadSession, setSession, tellWindows } from './session.ts'

const props = defineProps<{ invite: string }>()
const invited = ref(!!props.invite)
const code = ref(props.invite)
const name = ref('')
const password = ref('')
const visible = ref(false)
const busy = ref(false)
const error = ref('')

/** The code has no place in the history of the browser. */
function leaveInvite() { if (location.hash.startsWith('#invite-')) { history.replaceState(null, '', '#'); dispatchEvent(new Event('hashchange')) } }
async function send() {
  error.value = ''
  busy.value = true
  try {
    const now = invited.value ? await api<SessionState>('POST', '/invite', { code: code.value.trim(), password: password.value }) : await api<SessionState>('POST', '/session', { name: name.value, password: password.value })
    leaveInvite()
    setSession(now)
    tellWindows()
  } catch (e) { error.value = (e as Error).message; void loadSession() }
  busy.value = false
}
function turn() { invited.value = !invited.value; password.value = ''; error.value = '' }
onMounted(() => { document.title = 'InkCell' })
</script>

<template>
  <main class="home">
    <h1 class="sr">InkCell</h1>
    <PixelScape />
    <div class="desk">
      <div class="intro"><p>{{ invited ? t.team.inviteNote : t.team.enterNote }}</p></div>
      <h2 class="rule">{{ invited ? t.team.inviteTitle : t.team.enterTitle }}</h2>
      <p v-if="error" class="notice" role="alert">{{ error }}</p>
      <form :key="`${invited}`" class="signin enter" @submit.prevent="send">
        <label v-if="invited">{{ t.team.code }}<input v-model="code" class="field" autocomplete="off" spellcheck="false" maxlength="200" required :autofocus="!invite"></label>
        <label v-else>{{ t.team.name }}<input v-model="name" class="field" autocomplete="username" maxlength="40" required autofocus></label>
        <label>{{ invited ? t.team.newPassword : t.team.password }}<input v-model="password" class="field" :type="visible ? 'text' : 'password'" :autocomplete="invited ? 'new-password' : 'current-password'" :minlength="invited ? 10 : undefined" maxlength="200" required :autofocus="!!invite" :aria-describedby="invited ? 'password-note' : undefined"></label>
        <p v-if="invited" id="password-note" class="hint">{{ t.team.passwordNote }}</p>
        <div class="buttons"><button class="btn primary" :disabled="busy">{{ invited ? t.team.join : t.team.enter }}</button><button type="button" class="btn quiet toggle" :aria-pressed="visible" @click="visible = !visible">{{ t.team.show }}</button></div>
        <div class="buttons"><button v-if="account" type="button" class="btn quiet" @click="leaveInvite">{{ t.team.goOnAs(account.name) }}</button><button v-else type="button" class="btn quiet" @click="turn">{{ invited ? t.team.noInvite : t.team.haveInvite }}</button></div>
      </form>
    </div>
  </main>
</template>
