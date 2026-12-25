<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef } from 'vue'
import { t } from './lang.ts'
import { canSignIn, login, loginBusy, loginError, signOut, startLogin } from './login.ts'
import LoginNotice from './LoginNotice.vue'
import { team } from './session.ts'

defineOptions({ inheritAttrs: false })
const dialog = useTemplateRef('dialog')
const opened = ref(false)
const waiting = computed(() => login.value?.signIn === 'waiting')
const ready = computed(() => login.value?.status === 'ready')
/** In team mode there is another account beside it, so this one says whose it is. */
const label = computed(() => (team.value ? t.value.accountTitle : waiting.value ? t.value.accountWaiting : ready.value ? t.value.accountIn : t.value.accountOut))
const plan = (name: string) => name.charAt(0).toUpperCase() + name.slice(1)

async function open() {
  if (!waiting.value) loginError.value = ''
  opened.value = true
  await nextTick()
  dialog.value!.showModal()
  if (!waiting.value && !ready.value) void startLogin()
}
/** The event comes a moment later, when it may be open again. */
function closed() {
  opened.value = dialog.value!.open
  if (!opened.value && ready.value && !waiting.value) loginError.value = ''
}
</script>

<template>
  <!-- Others on the network cannot change the account, so they do not see it. A guest has their own. -->
  <button v-if="canSignIn && login!.status !== 'missing'" type="button" v-bind="$attrs" @click="open">{{ label }}</button>
  <dialog ref="dialog" aria-labelledby="account-title" @close="closed">
    <header><h2 id="account-title" class="rule">{{ t.accountTitle }}</h2><button type="button" class="btn quiet" @click="dialog!.close()">{{ t.close }}</button></header>
    <div v-if="opened" class="body">
      <LoginNotice />
      <template v-if="ready && !waiting">
        <p v-if="login!.account?.email"><strong>{{ login!.account.email }}</strong><template v-if="login!.account.plan"><br>{{ t.accountPlan(plan(login!.account.plan)) }}</template></p>
        <p>{{ login!.own ? t.guestAccount : t.accountNote }}</p>
        <div class="choices"><button type="button" class="btn danger" :disabled="loginBusy" @click="signOut">{{ t.accountLeave }}</button><button type="button" class="btn primary" :disabled="loginBusy" @click="startLogin()">{{ t.accountChange }}</button></div>
      </template>
    </div>
  </dialog>
</template>
