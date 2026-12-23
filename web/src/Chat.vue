<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import type { BookState, Message, Revision } from '../../shared/types.ts'
import { countCells } from './changes.ts'
import LoginNotice from './LoginNotice.vue'

const props = defineProps<{ state: BookState; selection: string; pending: boolean }>()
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
watch(() => [props.state.messages.length, props.state.turn?.text, props.state.turn?.steps.length], async (now, old) => {
  if (now[0] !== old?.[0]) pinned = true
  await nextTick()
  if (pinned && talk.value) talk.value.scrollTop = talk.value.scrollHeight
}, { immediate: true })
</script>

<template>
  <aside class="chat" aria-label="Conversation with Claude">
    <div ref="talk" class="talk" @scroll.passive="onScroll">
      <LoginNotice />
      <section v-for="t in turns" :key="t.key" class="request">
        <p v-if="t.asked" class="asked">{{ t.asked.text }}</p>
        <template v-if="isLive(t)">
          <ul class="steps"><li v-for="(s, i) in state.turn!.steps.slice(-6)" :key="i">{{ s }}</li></ul>
          <p v-if="state.turn!.text" class="answer">{{ state.turn!.text }}</p>
          <div class="working" role="status">Claude is working</div>
        </template>
        <template v-else-if="t.answer">
          <template v-if="t.answer.steps.length">
            <ul v-if="t.answer.steps.length <= 4" class="steps"><li v-for="(s, i) in t.answer.steps" :key="i">{{ s }}</li></ul>
            <details v-else class="steps"><summary>{{ t.answer.steps.length }} steps</summary><ul class="steps"><li v-for="(s, i) in t.answer.steps" :key="i">{{ s }}</li></ul></details>
          </template>
          <p class="answer" :class="{ failed: t.answer.status === 'error' }">{{ t.answer.text }}</p>
          <div v-if="t.revision" class="result">
            <button v-if="t.cells" class="mark" @click="emit('show', t.revision)">{{ t.cells.toLocaleString() }} {{ t.cells === 1 ? 'cell' : 'cells' }} changed</button>
            <button class="btn quiet" :disabled="!!state.turn || pending" @click="emit('revert', t.revision.id)">{{ t.revision.id === lastRevision ? 'Undo' : 'Go back to before this' }}</button>
          </div>
        </template>
      </section>
      <div v-if="!turns.length" class="examples">
        <p>Tell Claude what this workbook needs. For example:</p>
        <button v-for="s in examples" :key="s" @click="example(s)">{{ s }}</button>
      </div>
    </div>
    <div class="foot">
      <form class="composer" @submit.prevent="send">
        <button v-if="withSelection" type="button" class="ref btn-ref" :aria-label="`Selection ${selection} goes with the request. Remove it`" title="Leave the selection out" @click="withSelection = false">{{ selection }} <span aria-hidden="true">×</span></button>
        <textarea ref="box" v-model="text" aria-label="Request" placeholder="Ask for a change, or ask about the data" @keydown.enter="enter" />
        <div class="row">
          <select v-model="model" class="pick" aria-label="Model"><option value="sonnet">Sonnet</option><option value="opus">Opus</option><option value="haiku">Haiku</option></select>
          <button v-if="state.turn" type="button" class="btn" @click="emit('stop')">Stop</button>
          <button v-else class="btn primary" :disabled="!text.trim() || pending">Send</button>
        </div>
      </form>
    </div>
  </aside>
</template>
