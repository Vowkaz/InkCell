<script setup lang="ts">
import { computed, onMounted, ref, useTemplateRef } from 'vue'
import type { Account, LogEntry, SessionState } from '../../shared/types.ts'
import { api } from './api.ts'
import { copyText } from './clipboard.ts'
import { t, when } from './lang.ts'
import { account, setSession, tellWindows } from './session.ts'

const PAGE = 100
const accounts = ref<Account[] | null>(null)
const log = ref<LogEntry[]>([])
const older = ref(false)
const error = ref('')
const busy = ref(false)
const name = ref('')
const kind = ref<Account['kind']>('person')
const admin = ref(false)
/** An invitation or a key, which the server says only once. */
const secret = ref<{ name: string; kind: Account['kind']; text: string } | null>(null)
const copied = ref(false)
/** Waiting for the person to be sure. */
const doubt = ref<{ who: Account; what: 'cancel' | 'key' } | null>(null)
const secretBox = useTemplateRef('secretBox')
const sure = useTemplateRef('sure')
const offBox = useTemplateRef('offBox')
const password = ref('')
const offError = ref('')
/** The link starts with the address of this page. */
const here = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
type Made = { invite: string } | { key: string }

async function attempt(fn: () => Promise<void>) {
  error.value = ''
  busy.value = true
  try { await fn() } catch (e) { error.value = (e as Error).message }
  busy.value = false
}
async function load() {
  const [all, last] = await Promise.all([api<Account[]>('GET', '/accounts'), api<LogEntry[]>('GET', `/log?limit=${PAGE}`)])
  accounts.value = all
  log.value = last
  older.value = last.length === PAGE
}
const more = () => attempt(async () => {
  const next = await api<LogEntry[]>('GET', `/log?limit=${PAGE}&before=${log.value.at(-1)!.id}`)
  log.value.push(...next)
  older.value = next.length === PAGE
})
function give(who: { name: string; kind: Account['kind'] }, made: Made) {
  // After the #, so that it never reaches a server or its log.
  secret.value = { ...who, text: 'key' in made ? made.key : `${location.origin}/#invite-${made.invite}` }
  copied.value = false
  secretBox.value!.showModal()
}
const add = () => attempt(async () => {
  const who = { name: name.value.trim(), kind: kind.value }
  give(who, await api<Made>('POST', '/accounts', { ...who, admin: kind.value === 'person' && admin.value }))
  name.value = ''
  admin.value = false
  await load()
})
const renew = (who: Account) => attempt(async () => { give(who, await api<Made>('POST', `/accounts/${who.id}/renew`, {})); await load() })
function ask(who: Account, what: 'cancel' | 'key') { doubt.value = { who, what }; sure.value!.showModal() }
async function go() {
  const { who, what } = doubt.value!
  sure.value!.close()
  if (what === 'key') await renew(who)
  else await attempt(async () => { await api('DELETE', `/accounts/${who.id}`); await load() })
}
function askOff() { offError.value = ''; offBox.value!.showModal() }
async function turnOff() {
  offError.value = ''
  busy.value = true
  try {
    const now = await api<SessionState>('POST', '/team/off', { password: password.value })
    location.hash = '#'
    setSession(now)
    tellWindows()
  } catch (e) { offError.value = (e as Error).message }
  busy.value = false
}
async function copy() {
  try { await copyText(secret.value!.text); copied.value = true } catch (e) { error.value = t.value.noCopy((e as Error).message) }
}
const about = (a: Account) => [a.kind === 'agent' ? t.value.team.agent : a.admin ? t.value.team.isAdmin : t.value.team.person, ...(a.status === 'active' ? [] : [t.value.team[a.status]])].join(', ')
const lines = computed(() => log.value.map(e => {
  const subject = e.subject ?? (e.event === 'access' ? t.value.team.everyone : ''), known = e.who?.name ?? (e.event.endsWith('-failed') ? t.value.team.unknown : t.value.team.command)
  const text = t.value.team.events[e.event](subject, e.book?.name ?? '', e.role ? t.value.team[e.role] : t.value.team.none)
  return { id: e.id, text: e.role && e.event.startsWith('account-') ? `${text} (${t.value.team.isAdmin})` : text, small: [known, when(e.at), ...(e.address ? [t.value.team.address(e.address)] : [])].join(', ') }
}))
onMounted(() => { document.title = `${t.value.team.title} - InkCell`; void attempt(load) })
</script>

<template>
  <main class="home desk team">
    <a class="btn quiet" href="#">{{ t.workbooks }}</a>
    <h1 class="sr">{{ t.team.title }}</h1>
    <p v-if="error" class="notice" role="alert">{{ error }}</p>
    <h2 class="rule">{{ t.team.peopleTitle }}</h2>
    <ul class="versions">
      <li v-for="a in accounts" :key="a.id">
        <div><strong>{{ a.name }}</strong><small>{{ about(a) }}</small></div>
        <button type="button" class="btn quiet" :disabled="busy" :aria-label="`${a.kind === 'agent' ? t.team.newKey : t.team.newInvite}: ${a.name}`" @click="a.kind === 'agent' && a.status === 'active' ? ask(a, 'key') : renew(a)">{{ a.kind === 'agent' ? t.team.newKey : t.team.newInvite }}</button>
        <button v-if="a.status !== 'cancelled'" type="button" class="btn quiet danger" :disabled="busy" :aria-label="`${t.team.cancel}: ${a.name}`" @click="ask(a, 'cancel')">{{ t.team.cancel }}</button>
      </li>
    </ul>
    <h2 class="rule">{{ t.team.addTitle }}</h2>
    <form class="signin" @submit.prevent="add">
      <label>{{ t.team.name }}<input v-model="name" class="field" autocomplete="off" maxlength="40" required></label>
      <label>{{ t.team.kind }}<select v-model="kind" class="field"><option value="person">{{ t.team.person }}</option><option value="agent">{{ t.team.agent }}</option></select></label>
      <template v-if="kind === 'person'">
        <div class="buttons"><button type="button" class="btn quiet toggle" :aria-pressed="admin" aria-describedby="admin-note" @click="admin = !admin">{{ t.team.admin }}</button></div>
        <p id="admin-note" class="hint">{{ t.team.adminNote }}</p>
      </template>
      <div class="buttons"><button class="btn primary" :disabled="busy || !name.trim()">{{ t.team.add }}</button></div>
    </form>
    <template v-if="here">
      <h2 class="rule">{{ t.team.mode }}</h2>
      <div class="buttons"><button type="button" class="btn danger" :disabled="busy" @click="askOff">{{ t.team.turnOff }}</button></div>
    </template>
    <h2 class="rule">{{ t.team.log }}</h2>
    <ul class="versions"><li v-for="x in lines" :key="x.id"><div><strong>{{ x.text }}</strong><small>{{ x.small }}</small></div></li></ul>
    <button v-if="older" type="button" class="btn" :disabled="busy" @click="more">{{ t.team.more }}</button>
    <dialog ref="secretBox" aria-labelledby="secret-title" @close="secret = null">
      <header><h2 id="secret-title" class="rule">{{ secret && (secret.kind === 'agent' ? t.team.keyFor(secret.name) : t.team.inviteFor(secret.name)) }}</h2><button type="button" class="btn quiet" @click="secretBox!.close()">{{ t.close }}</button></header>
      <div v-if="secret" class="body">
        <div class="sharelink"><input class="field" readonly aria-labelledby="secret-title" :value="secret.text" @focus="($event.target as HTMLInputElement).select()"><button type="button" class="btn" @click="copy">{{ copied ? t.copied : t.shareCopy }}</button></div>
        <p class="hint">{{ secret.kind === 'agent' ? t.team.keyOnce : t.team.inviteOnce }}</p>
        <p v-if="secret.kind === 'person' && here" class="hint">{{ t.team.inviteHere }}</p>
      </div>
    </dialog>
    <dialog ref="sure" aria-labelledby="team-sure">
      <header><h2 id="team-sure" class="rule">{{ doubt?.what === 'key' ? t.team.keyTitle : t.team.cancelTitle }}</h2></header>
      <div class="body">
        <p>{{ doubt && (doubt.what === 'key' ? t.team.keyBody(doubt.who.name) : t.team.cancelBody(doubt.who.name)) }}</p>
        <div class="choices"><button type="button" class="btn" @click="sure!.close()">{{ t.cancel }}</button><button type="button" class="btn danger" @click="go">{{ doubt?.what === 'key' ? t.team.newKey : t.team.cancelYes }}</button></div>
      </div>
    </dialog>
    <dialog ref="offBox" aria-labelledby="team-off" @close="password = ''">
      <header><h2 id="team-off" class="rule">{{ t.team.turnOff }}</h2></header>
      <form class="body signin" @submit.prevent="turnOff">
        <p>{{ t.team.turnOffBody }}</p>
        <p v-if="offError" class="notice" role="alert">{{ offError }}</p>
        <input class="sr" type="text" autocomplete="username" :value="account?.name" tabindex="-1" aria-hidden="true" readonly>
        <label>{{ t.team.oldPassword }}<input v-model="password" class="field" type="password" autocomplete="current-password" maxlength="200" required autofocus aria-describedby="team-off-note"></label>
        <p id="team-off-note" class="hint">{{ t.team.turnOffForgot }}</p>
        <div class="choices"><button type="button" class="btn" @click="offBox!.close()">{{ t.cancel }}</button><button class="btn danger" :disabled="busy">{{ t.team.turnOff }}</button></div>
      </form>
    </dialog>
  </main>
</template>
