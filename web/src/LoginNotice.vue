<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useTemplateRef, watch } from 'vue'
import { t } from './lang.ts'
import { cancelLogin, canSignIn, checkLogin, login, loginBusy, loginDone, loginError, lookAgain, sendCode, startLogin } from './login.ts'

/** The answer that failed for lack of a sign-in, if it is the last one. Claude Code may only find that out when asked. */
const props = defineProps<{ refused?: number }>()

const refused = ref(false)
const code = ref('')
const root = useTemplateRef('root')
const link = useTemplateRef('link')
const waiting = computed(() => login.value?.signIn === 'waiting')
const needed = computed(() => !!login.value && login.value.status !== 'ready' || refused.value)
/** The sign-in was started from here, so the focus follows it. */
let mine = false

function start(console = false) { mine = true; void startLogin(console) }
function again() { refused.value = false; void lookAgain() }

// What went wrong on another page is old news, but the dialog opens on a sign-in that is already going.
onMounted(() => (root.value!.closest('dialog') ? checkLogin() : lookAgain()))
watch(() => props.refused, id => { refused.value = !!id; if (id) { loginDone.value = false; void checkLogin() } })
watch(waiting, async on => {
  const focused = mine || !!root.value?.closest('dialog') || root.value?.contains(document.activeElement)
  if (!on) { code.value = ''; mine = false; if (loginDone.value) refused.value = false }
  await nextTick()
  if (focused) (on ? link.value : root.value)?.focus()
})
// The conversation is read from the bottom, where this sits.
watch([waiting, needed, loginError], async () => { await nextTick(); if (root.value?.closest('.talk')) root.value.scrollIntoView({ block: 'nearest' }) })
</script>

<template>
  <div ref="root" class="login" tabindex="-1">
    <form v-if="waiting" class="signin" @submit.prevent="sendCode(code.trim())">
      <p role="status">{{ login!.own ? t.guestWaiting : t.loginWaiting }}</p>
      <p><a ref="link" :href="login!.url" target="_blank" rel="noopener noreferrer">{{ login!.own ? t.guestLink : t.loginLink }}</a></p>
      <p v-if="login!.own" class="hint">{{ t.guestLogin }}</p>
      <label>{{ t.loginCode }}<input v-model="code" class="field" autocomplete="off" spellcheck="false" maxlength="2000"></label>
      <p v-if="loginError" class="notice" role="alert">{{ loginError }}</p>
      <div class="buttons"><button type="button" class="btn" @click="cancelLogin">{{ t.cancel }}</button><button class="btn primary" :disabled="loginBusy || !code.trim()">{{ t.loginSend }}</button></div>
    </form>
    <div v-else-if="needed || loginError" class="signin">
      <p class="notice" role="alert">{{ loginError || (login?.status === 'missing' ? t.loginMissing : canSignIn ? t.loginNeeded : t.loginOut) }}</p>
      <p v-if="needed && login?.own" class="hint">{{ t.guestLogin }}</p>
      <div v-if="needed" class="buttons">
        <button v-if="login?.status !== 'missing' && canSignIn" type="button" class="btn primary" :disabled="loginBusy" @click="start()">{{ t.loginStart }}</button>
        <button v-if="login?.status !== 'missing' && login?.own" type="button" class="btn" :disabled="loginBusy" @click="start(true)">{{ t.loginConsole }}</button>
        <button type="button" class="btn quiet" :disabled="loginBusy" @click="again">{{ t.checkAgain }}</button>
      </div>
    </div>
    <p v-else-if="loginDone" role="status">{{ t.loginDone }}</p>
  </div>
</template>
