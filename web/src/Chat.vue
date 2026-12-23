<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import type { BookState, Message, Revision } from '../../shared/types.ts'
import { phases as scenes } from './art.ts'
import AsciiScene from './AsciiScene.vue'
import { countCells } from './changes.ts'
import LoginNotice from './LoginNotice.vue'
import PixelSprite from './PixelSprite.vue'

const props = defineProps<{ state: BookState; selection: string; pending: boolean; open: boolean }>()
const emit = defineEmits<{ send: [text: string, model: string, withSelection: boolean]; stop: []; show: [Revision]; revert: [number] }>()

const text = defineModel<string>('text', { required: true })
const saved = (() => { try { return localStorage.getItem('model') } catch { return null } })()
const model = ref(['sonnet', 'opus', 'haiku'].includes(saved ?? '') ? saved! : 'sonnet')
watch(model, m => { try { localStorage.setItem('model', m) } catch { /* only a convenience */ } })
const withSelection = ref(true)
watch(() => props.selection, () => { withSelection.value = true })

interface Turn { key: number; asked?: Message; answer?: Message; revision?: Revision; cells: number }
const turns = computed(() => {
  const byId = new Map(props.state.revisions.map(r => [r.id, r]))
  const out: Turn[] = []
  for (const m of props.state.messages) {
    const last = out.at(-1)
    if (m.role === 'user') out.push({ key: m.id, asked: m, cells: 0 })
    else {
      const revision = m.revisionId ? byId.get(m.revisionId) : undefined
      const done = { answer: m, revision, cells: revision ? countCells(revision.changes) : 0 }
      if (last && !last.answer) Object.assign(last, done)
      else out.push({ key: m.id, ...done })
    }
  }
  return out
})
const lastRevision = computed(() => props.state.revisions.at(-1)?.id)
const isLive = (t: Turn) => !!props.state.turn && t === turns.value.at(-1)

/** Steps done out of the ones a request goes through. A correction writes and runs again. */
const bars = { writing: 2, running: 4, checking: 6, fixing: 2 }
const bar = (n: number) => `[${'#'.repeat(n)}${'.'.repeat(8 - n)}]`
const phases = { writing: 'Writing the script', running: 'Running it on a copy', checking: 'Checking the result', fixing: 'Correcting the script' }
const examples = ['Create a monthly budget with income, expenses and a balance', 'Add a total row at the bottom and format it in bold', 'Find rows that look duplicated and mark them in a new column']
const box = useTemplateRef('box')
const talk = useTemplateRef('talk')
function send() {
  if (!text.value.trim() || props.state.turn || props.pending) return
  emit('send', text.value.trim(), model.value, withSelection.value)
}
function enter(e: KeyboardEvent) { if (!e.shiftKey && !e.isComposing) { e.preventDefault(); send() } }
function example(s: string) { text.value = s; box.value?.focus() }

let pinned = true
const onScroll = () => { const el = talk.value!; pinned = el.scrollHeight - el.scrollTop - el.clientHeight < 60 }
watch(() => [props.state.messages.length, props.state.turn?.phase], async (now, old) => {
  if (now[0] !== old?.[0]) pinned = true
  await nextTick()
  if (pinned && talk.value) talk.value.scrollTop = talk.value.scrollHeight
}, { immediate: true })
</script>

<template>
  <aside class="chat" aria-label="Conversation with Claude">
    <h2 class="rule">Chat</h2>
    <div ref="talk" class="talk" @scroll.passive="onScroll">
      <LoginNotice />
      <section v-for="t in turns" :key="t.key" class="request">
        <p v-if="t.asked" class="asked">{{ t.asked.text }}</p>
        <div v-if="isLive(t)" class="working">
          <AsciiScene :scene="scenes[state.turn!.phase]" :size="5" />
          <p><span class="bar" aria-hidden="true">{{ bar(bars[state.turn!.phase]) }}</span> <span role="status">{{ phases[state.turn!.phase] }}</span></p>
        </div>
        <template v-else-if="t.answer">
          <p class="answer" :class="{ failed: t.answer.status === 'error' }"><PixelSprite v-if="t.revision" name="check" :size="2" /><PixelSprite v-else-if="t.answer.status === 'error'" name="cross" :size="2" />{{ t.answer.text }}</p>
          <ul v-if="t.answer.steps.length" class="steps"><li v-for="(s, i) in t.answer.steps" :key="i">{{ s }}</li></ul>
          <div v-if="t.revision" class="result">
            <button v-if="t.cells" class="mark" @click="emit('show', t.revision)">{{ t.cells.toLocaleString() }} {{ t.cells === 1 ? 'cell' : 'cells' }} changed</button>
            <button class="btn quiet" :disabled="!!state.turn || pending" @click="emit('revert', t.revision.id)">{{ t.revision.id === lastRevision ? 'Undo' : 'Go back to before this' }}</button>
          </div>
          <details v-if="t.answer.script" class="script"><summary>Script</summary><pre tabindex="0">{{ t.answer.script }}</pre></details>
        </template>
      </section>
      <div v-if="!turns.length" class="examples">
        <PixelSprite name="idle" :size="6" />
        <p>Tell Claude what this workbook needs. For example:</p>
        <button v-for="s in examples" :key="s" @click="example(s)">{{ s }}</button>
      </div>
    </div>
    <div class="foot">
      <form class="composer box" @submit.prevent="send">
        <button v-if="withSelection" type="button" class="ref btn-ref" :aria-label="`Selection ${selection} goes with the request. Remove it`" title="Leave the selection out" @click="withSelection = false">[{{ selection }}] <span aria-hidden="true">×</span></button>
        <div class="ask"><textarea ref="box" v-model="text" aria-label="Request" placeholder="Ask for a change, or ask about the data" @keydown.enter="enter" /></div>
        <div class="row">
          <select v-model="model" class="pick" aria-label="Model"><option value="sonnet">Sonnet</option><option value="opus">Opus</option><option value="haiku">Haiku</option></select>
          <button v-if="state.turn" type="button" class="btn" @click="emit('stop')">Stop</button>
          <button v-else class="btn primary" :disabled="!text.trim() || pending">Send</button>
        </div>
      </form>
    </div>
  </aside>
</template>
