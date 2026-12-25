<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { SessionState } from '../../shared/types.ts'
import { api } from './api.ts'
import { t } from './lang.ts'
import PixelScape from './PixelScape.vue'
import { account, loadSession, setSession, tellWindows } from './session.ts'

const props = defineProps<{ invite: string; link: string }>()
/** Came by the link of a workbook, and has no account yet. */
const joining = ref(!!props.link)
const invited = ref(!!props.invite)
const code = ref(props.invite)
const name = ref('')
const password = ref('')
const visible = ref(false)
const busy = ref(false)
const error = ref('')

/** The code has no place in the history of the browser. */
function leave(to = '#') { if (/^#(invite|link)-/.test(location.hash)) { history.replaceState(null, '', to); dispatchEvent(new Event('hashchange')) } }
async function send() {
  error.value = ''
  busy.value = true
  try {
    if (props.link && (joining.value || account.value)) {
      const { book, session } = await api<{ book: number; session: SessionState }>('POST', '/link', { code: props.link, ...(!account.value && { name: name.value, password: password.value }) })
      setSession(session)
      tellWindows()
      return leave(`#book-${book}`)
    }
    const now = invited.value ? await api<SessionState>('POST', '/invite', { code: code.value.trim(), password: password.value }) : await api<SessionState>('POST', '/session', { name: name.value, password: password.value })
    if (!props.link) leave()
    setSession(now)
    tellWindows()
    if (props.link) return await send()
  } catch (e) { error.value = (e as Error).message; void loadSession() } finally { busy.value = false }
}
function turn() { if (props.link) joining.value = !joining.value; else invited.value = !invited.value; password.value = ''; error.value = '' }
onMounted(() => { document.title = 'InkCell'; if (props.link && account.value) void send() })
/** A password is being chosen, and not typed again. */
const fresh = computed(() => invited.value || joining.value)
</script>

<template>
  <main class="home">
    <h1 class="sr">InkCell</h1>
    <PixelScape />
    <div class="desk">
      <div class="intro"><p>{{ link ? t.team.linkNote : invited ? t.team.inviteNote : t.team.enterNote }}</p></div>
      <h2 class="rule">{{ joining ? t.team.linkTitle : invited ? t.team.inviteTitle : t.team.enterTitle }}</h2>
      <p v-if="error" class="notice" role="alert">{{ error }}</p>
      <form v-if="!(link && account)" :key="`${fresh}`" class="signin enter" @submit.prevent="send">
        <label v-if="invited">{{ t.team.code }}<input v-model="code" class="field" autocomplete="off" spellcheck="false" maxlength="200" required :autofocus="!invite"></label>
        <label v-else>{{ t.team.name }}<input v-model="name" class="field" autocomplete="username" maxlength="40" required autofocus></label>
        <label>{{ fresh ? t.team.newPassword : t.team.password }}<input v-model="password" class="field" :type="visible ? 'text' : 'password'" :autocomplete="fresh ? 'new-password' : 'current-password'" :minlength="fresh ? 10 : undefined" maxlength="200" required :autofocus="!!invite" :aria-describedby="fresh ? 'password-note' : undefined"></label>
        <p v-if="fresh" id="password-note" class="hint">{{ t.team.passwordNote }}</p>
        <div class="buttons"><button class="btn primary" :disabled="busy">{{ fresh ? t.team.join : t.team.enter }}</button><button type="button" class="btn quiet toggle" :aria-pressed="visible" @click="visible = !visible">{{ t.team.show }}</button></div>
        <div class="buttons"><button v-if="account" type="button" class="btn quiet" @click="leave()">{{ t.team.goOnAs(account.name) }}</button><button v-else type="button" class="btn quiet" @click="turn">{{ fresh ? t.team.noInvite : link ? t.team.noAccount : t.team.haveInvite }}</button></div>
      </form>
      <div v-else-if="error" class="buttons"><button type="button" class="btn" @click="leave()">{{ t.team.goOnAs(account.name) }}</button></div>
    </div>
  </main>
</template>
