import { computed, ref } from 'vue'
import type { SessionState } from '../../shared/types.ts'
import { api, onStranger } from './api.ts'
import { checkLogin, login } from './login.ts'

/** Whether this InkCell has accounts, and which one this is. Null until known. */
export const session = ref<SessionState | null>(null)
export const sessionError = ref('')
export const team = computed(() => !!session.value?.team)
export const account = computed(() => session.value?.account ?? null)

export function setSession(now: SessionState) {
  const other = now.team !== session.value?.team || now.account?.id !== session.value?.account?.id
  session.value = now
  // What the last account could do with Claude says nothing of this one.
  if (!other) return
  login.value = null
  if (!now.team || now.account) void checkLogin()
}
export async function loadSession() {
  sessionError.value = ''
  try { setSession(await api<SessionState>('GET', '/session')) } catch (e) { if (!session.value) sessionError.value = (e as Error).message }
}
onStranger.run = () => { void loadSession() }

// Every window of this browser has the same account, so one that comes in or leaves tells the others.
const windows = new BroadcastChannel('inkcell-session')
export const tellWindows = () => windows.postMessage('changed')
windows.onmessage = () => { void loadSession() }
const again = () => { if (!document.hidden && team.value) void loadSession() }
document.addEventListener('visibilitychange', again)
addEventListener('focus', again)
