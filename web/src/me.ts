import { ref, watch } from 'vue'

const read = (key: string) => { try { return localStorage.getItem(key) } catch { return null } }
const save = (key: string, value: string) => { try { localStorage.setItem(key, value) } catch { /* only a convenience */ } }
/** `crypto.randomUUID` does not exist on a page that came over the network without encryption. */
const secret = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('')

/** Tells this tab from the others. Only the server gets to know it. */
export const tabKey = secret()
/** Tells this browser from the others, so that a name can change and the person stays the same. */
export const browserKey = (() => {
  const old = read('me')
  if (old && /^[0-9a-f]{32}$/.test(old)) return old
  const made = secret()
  save('me', made)
  return made
})()
/** The name others see. Empty until the person chooses one. */
export const myName = ref((read('name') ?? '').slice(0, 40))
watch(myName, n => save('name', n))
/** Another tab changed it. */
addEventListener('storage', e => { if (e.key === 'name') myName.value = e.newValue ?? '' })
/** What this browser is called in the history. The server says it. */
export const myId = ref('')
/** The dialog to choose a name is open. */
export const naming = ref(false)
