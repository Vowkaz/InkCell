import { computed, ref, watch } from 'vue'
import type { Author } from '../../shared/types.ts'
import { type Lang, texts, translate } from './texts.ts'

function first(): Lang {
  let saved: string | null = null
  try { saved = localStorage.getItem('lang') } catch { /* only a convenience */ }
  // Without a choice, the first language of the browser that there is a text for.
  return ([saved, ...navigator.languages].map(l => l?.slice(0, 2)).find(l => l && l in texts) as Lang | undefined) ?? 'en'
}
export const lang = ref<Lang>(first())
export const t = computed(() => texts[lang.value])
export const fromServer = (text: string) => translate(t.value, text)
/** Who has not chosen a name is `Guest 2` for the server. */
export function personName({ name, agent }: Author) {
  if (agent) return t.value.agent(name)
  const n = /^Guest (\d+)$/.exec(name)?.[1]
  return n ? t.value.guest(n) : name
}
export const when = (time: number) => new Date(time).toLocaleString(t.value.locale, { dateStyle: 'medium', timeStyle: 'short' })

watch(lang, l => { document.documentElement.lang = t.value.locale; try { localStorage.setItem('lang', l) } catch { /* only a convenience */ } })
document.documentElement.lang = t.value.locale
