<script setup lang="ts">
import { computed } from 'vue'
import { sprites } from './art.ts'

const props = defineProps<{ name: keyof typeof sprites; size: number }>()
const FILL: Record<string, string> = { c: 'carbon', y: 'canary', r: 'rose-deep', w: 'sheet', k: 'ink', a: 'alert' }
const rows = computed(() => sprites[props.name])
/** One rectangle for each run of equal pixels. */
const runs = computed(() => rows.value.flatMap((row, y) => [...row.matchAll(/([a-z])\1*/g)].map(m => ({ x: m.index, y, w: m[0].length, fill: `var(--${FILL[m[1]]})`, eye: m[1] === 'k' && y < 8 }))))
</script>

<template>
  <svg class="sprite" aria-hidden="true" :viewBox="`0 0 ${rows[0].length} ${rows.length}`" :width="rows[0].length * size" :height="rows.length * size" shape-rendering="crispEdges">
    <rect v-for="(r, i) in runs" :key="i" :x="r.x" :y="r.y" :width="r.w" height="1" :style="{ fill: r.fill }" :class="{ eye: r.eye }" />
  </svg>
</template>
