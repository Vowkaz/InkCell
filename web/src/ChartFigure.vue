<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import type { ChartView } from '../../shared/types.ts'
import { draw, type Hit } from './chart.ts'
import { t } from './lang.ts'
import { darkMark } from './shade.ts'
import { dark } from './theme.ts'

const props = defineProps<{ view: ChartView; w: number; h: number; quiet?: boolean }>()

const NOTE = 20
const clip = useId()
const pen = document.createElement('canvas').getContext('2d')!
/** Texts are measured again once the font is there. */
const ready = ref(document.fonts.check('13px "Archivo Variable"'))
if (!ready.value) void document.fonts.load('13px "Archivo Variable"').catch(() => []).then(() => { ready.value = true })
const family = getComputedStyle(document.documentElement).getPropertyValue('--font-sans')
const measure = (text: string, bold?: boolean) => { pen.font = bold ? `650 15px ${family}` : `450 13px ${family}`; return pen.measureText(text).width }

const note = computed(() => (props.view.sampled ? t.value.chart.sampled(props.view.categories?.length || props.view.series?.[0]?.values.length || 0, props.view.sampled) : props.view.simplified ? t.value.chart.simplified : ''))
const height = computed(() => props.h - (note.value && props.h > 140 ? NOTE : 0))
const drawing = computed(() => (void ready.value, draw(props.view, props.w, height.value, measure, navigator.language)))
const tone = (hex: string) => (dark.value ? darkMark(hex) : hex)
const light = (hex: string) => { const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)); return r * .299 + g * .587 + b * .114 }
/** A text on a shape is dark or white, whichever reads better there. */
const ink = (on?: string) => (on ? (light(tone(on)) > 140 ? '#191a2c' : '#ffffff') : undefined)

const hit = ref<Hit | null>(null)
function move(e: PointerEvent) {
  const box = (e.currentTarget as Element).getBoundingClientRect()
  hit.value = props.quiet ? null : drawing.value.hit(e.clientX - box.left, e.clientY - box.top)
}
const tip = computed(() => {
  const x = hit.value
  if (!x || props.quiet) return null
  const rows = x.rows.slice(0, 12)
  return { ...x, rows, more: x.rows.length - rows.length, style: { [x.x > props.w / 2 ? 'right' : 'left']: `${(x.x > props.w / 2 ? props.w - x.x : x.x) + 12}px`, top: `${Math.max(0, Math.min(x.y - 20, props.h - 40 - rows.length * 18))}px` } }
})
</script>

<template>
  <div class="chartfigure" @pointermove="move" @pointerleave="hit = null">
    <svg :width="w" :height="height" aria-hidden="true">
      <defs><clipPath :id="clip"><rect :x="drawing.plot.x - 4" :y="drawing.plot.y - 5" :width="drawing.plot.w + 8" :height="drawing.plot.h + 6" /></clipPath></defs>
      <line v-for="(l, i) in drawing.lines" :key="`l${i}`" :class="l.role" :x1="l.x1" :x2="l.x2" :y1="l.y1" :y2="l.y2" />
      <g :clip-path="`url(#${clip})`">
        <template v-for="(m, i) in drawing.marks" :key="i">
          <rect v-if="m.kind === 'bar'" :x="m.x" :y="m.y" :width="m.w" :height="m.h" :fill="tone(m.color)" />
          <circle v-else-if="m.kind === 'dot'" class="dot" :cx="m.x" :cy="m.y" r="4" :fill="tone(m.color)" />
          <path v-else-if="m.kind === 'line'" class="stroke" :d="m.d" :stroke="tone(m.color)" />
          <path v-else :class="m.kind" :d="m.d" :fill="tone(m.color)" />
        </template>
      </g>
      <line v-if="tip?.guide" class="axis" :x1="tip.guide.x1" :x2="tip.guide.x2" :y1="tip.guide.y1" :y2="tip.guide.y2" />
      <text v-for="(x, i) in drawing.texts" :key="`t${i}`" :class="x.role" :x="x.x" :y="x.y" :style="{ fill: ink(x.on) }" :text-anchor="x.at" dominant-baseline="central" :transform="x.turn && `rotate(-90 ${x.x} ${x.y})`">{{ x.text }}</text>
      <g v-for="(k, i) in drawing.keys" :key="`k${i}`">
        <template v-if="k.color && k.color !== 'none'">
          <line v-if="k.line" class="stroke" :x1="k.x" :x2="k.x + 12" :y1="k.y" :y2="k.y" :stroke="tone(k.color)" />
          <rect v-else :x="k.x + 1" :y="k.y - 5" width="10" height="10" :fill="tone(k.color)" />
        </template>
        <text :x="k.x + 18" :y="k.y" dominant-baseline="central">{{ k.text }}</text>
      </g>
      <text v-if="drawing.empty" :x="w / 2" :y="height / 2" text-anchor="middle">{{ t.chart.empty }}</text>
    </svg>
    <p v-if="note && height < h">{{ note }}</p>
    <div v-if="tip" class="charttip" :style="tip.style" aria-hidden="true">
      <b>{{ tip.title }}</b>
      <span v-for="(r, i) in tip.rows" :key="i"><i :style="{ background: tone(r.color) }" /><strong>{{ r.value }}</strong> {{ r.name }}</span>
      <span v-if="tip.more">+{{ tip.more }}</span>
    </div>
  </div>
</template>
