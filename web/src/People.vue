<script setup lang="ts">
import type { Person } from '../../shared/types.ts'
import { rectName } from '../../shared/a1.ts'
import { personName, t } from './lang.ts'

defineProps<{ people: Person[] }>()
const emit = defineEmits<{ go: [Person] }>()
const label = (p: Person) => (p.at ? t.value.personAt(personName(p.name), `${rectName(p.at.range)}, ${p.at.tab}`) : personName(p.name))
</script>

<template>
  <ul v-if="people.length" class="people" :aria-label="t.people">
    <li v-for="p in people" :key="p.n">
      <button type="button" class="person" :data-person="(p.n - 1) % 6 + 1" :aria-label="label(p)" :title="label(p)" :disabled="!p.at" @click="emit('go', p)"><span class="wide">{{ personName(p.name) }}</span><span class="narrow">{{ [...personName(p.name)][0] }}</span></button>
    </li>
  </ul>
</template>
