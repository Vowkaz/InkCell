import { computed, ref, watch } from 'vue'

export type Theme = 'auto' | 'light' | 'dark'
const order: Theme[] = ['auto', 'light', 'dark']
const system = matchMedia('(prefers-color-scheme: dark)')
const systemDark = ref(system.matches)
system.addEventListener('change', () => { systemDark.value = system.matches })

// index.html applies the saved choice before the first paint, so the page does not flash.
const saved = document.documentElement.dataset.theme as Theme
export const theme = ref<Theme>(order.includes(saved) ? saved : 'auto')
export const dark = computed(() => (theme.value === 'auto' ? systemDark.value : theme.value === 'dark'))
export const nextTheme = () => { theme.value = order[(order.indexOf(theme.value) + 1) % order.length] }

// Runs at once, so that whoever watches `dark` already finds the new colours.
watch(theme, t => {
  document.documentElement.dataset.theme = t
  try { localStorage.setItem('theme', t) } catch { /* only a convenience */ }
}, { flush: 'sync' })
