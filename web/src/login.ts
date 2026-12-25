import { computed, ref } from 'vue'
import { api } from './api.ts'
import { t } from './lang.ts'

/** The Claude account in use. `account` only comes to the computer that runs the app. */
export interface Login { status: 'ready' | 'signed-out' | 'missing'; local: boolean; guest?: true; signIn: 'none' | 'waiting' | 'done' | 'failed'; url?: string; account?: { email: string; plan: string } }

/** Shared, because the bar at the bottom and the notice on the page show the same sign-in. Null until known. */
export const login = ref<Login | null>(null)
/** Came by a shared link: everything but Claude, the account and deleting. */
export const guest = computed(() => !!login.value?.guest)
export const loginError = ref('')
export const loginBusy = ref(false)
/** Just signed in: true for a moment, so that the page can say so. */
export const loginDone = ref(false)
let timer: number | undefined
let latest = 0

export async function checkLogin() {
  clearTimeout(timer)
  const mine = ++latest
  let now = login.value
  try { now = await api<Login>('GET', '/login') } catch { /* the page reports its own errors */ }
  if (mine !== latest || !now) return
  const waited = login.value?.signIn === 'waiting'
  if (now.signIn === 'waiting') timer = window.setTimeout(checkLogin, 2000)
  else if (waited && now.signIn === 'done' && now.status === 'ready') {
    loginError.value = ''
    loginDone.value = true
    window.setTimeout(() => { loginDone.value = false }, 10_000)
  } else if (waited && now.signIn === 'failed') loginError.value ||= t.value.loginFailed
  login.value = now
}

async function attempt(method: string, url: string, body?: unknown) {
  loginError.value = ''
  loginBusy.value = true
  loginDone.value = false
  try { await api(method, url, body) } catch (e) { loginError.value = (e as Error).message }
  await checkLogin()
  loginBusy.value = false
}
export const startLogin = () => attempt('POST', '/login')
export const sendCode = (code: string) => attempt('POST', '/login/code', { code })
export const cancelLogin = () => attempt('DELETE', '/login')
export const signOut = () => attempt('POST', '/login/out')
export function lookAgain() { loginError.value = ''; return checkLogin() }
