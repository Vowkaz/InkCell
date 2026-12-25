<script setup lang="ts">
import { ref, useTemplateRef } from 'vue'
import { api } from './api.ts'
import { t } from './lang.ts'
import { account, loadSession, tellWindows } from './session.ts'

defineOptions({ inheritAttrs: false })
const dialog = useTemplateRef('dialog')
const old = ref('')
const next = ref('')
const busy = ref(false)
const done = ref(false)
const error = ref('')

function clear() { old.value = ''; next.value = ''; error.value = ''; done.value = false }
function open() { clear(); dialog.value!.showModal() }
async function attempt(fn: () => Promise<void>) {
  error.value = ''
  done.value = false
  busy.value = true
  try { await fn() } catch (e) { error.value = (e as Error).message }
  busy.value = false
}
const change = () => attempt(async () => { await api('PUT', '/session/password', { old: old.value, password: next.value }); clear(); done.value = true })
const leave = () => attempt(async () => { await api('DELETE', '/session'); tellWindows(); await loadSession() })
</script>

<template>
  <button type="button" v-bind="$attrs" @click="open">{{ t.team.account_(account!.name) }}</button>
  <Teleport to="body">
    <dialog ref="dialog" aria-labelledby="mine-title" @close="clear">
      <header><h2 id="mine-title" class="rule">{{ t.team.accountTitle }}</h2><button type="button" class="btn quiet" @click="dialog!.close()">{{ t.close }}</button></header>
      <form class="body signin" @submit.prevent="change">
        <p><strong>{{ account!.name }}</strong><template v-if="account!.admin"><br>{{ t.team.isAdmin }}</template></p>
        <p v-if="error" class="notice" role="alert">{{ error }}</p>
        <input class="sr" type="text" autocomplete="username" :value="account!.name" tabindex="-1" aria-hidden="true" readonly>
        <label>{{ t.team.oldPassword }}<input v-model="old" class="field" type="password" autocomplete="current-password" maxlength="200" required></label>
        <label>{{ t.team.newPassword }}<input v-model="next" class="field" type="password" autocomplete="new-password" minlength="10" maxlength="200" required aria-describedby="next-note"></label>
        <p id="next-note" class="hint">{{ t.team.passwordNote }}</p>
        <p v-if="done" role="status">{{ t.team.changed }}</p>
        <div class="choices"><button type="button" class="btn danger" :disabled="busy" @click="leave">{{ t.team.leave }}</button><button class="btn primary" :disabled="busy">{{ t.team.change }}</button></div>
      </form>
    </dialog>
  </Teleport>
</template>
