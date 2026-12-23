<script setup lang="ts">
import { onMounted, onUnmounted, useTemplateRef } from 'vue'
import { H, paint } from './scape.ts'

/** Decoration only: the page's heading and text say everything it means. */
const PIXEL = 3
const FPS = 12
const canvas = useTemplateRef('canvas')
const still = matchMedia('(prefers-reduced-motion: reduce)')
const dark = matchMedia('(prefers-color-scheme: dark)')
let image: ImageData | undefined
let request = 0
let drawn = -1
let sun = .6
let aim: number | null = null

function draw(seconds: number) {
  const el = canvas.value
  const g = el?.getContext('2d')
  if (!el || !g || !el.clientWidth) return
  const width = Math.max(100, Math.round(el.clientWidth / PIXEL))
  if (!image || image.width !== width) { el.width = width; el.height = H; image = g.createImageData(width, H) }
  // Without a pointer the sun drifts by itself, clear of the name.
  const goal = aim ?? (still.matches ? .6 : .74 - .16 * Math.cos(seconds * .06))
  sun = still.matches ? goal : sun + (goal - sun) * .16
  paint(image.data, { width, seconds, sun, night: dark.matches })
  g.putImageData(image, 0, 0)
}
function tick(now: number) {
  const n = Math.floor(now / 1000 * FPS)
  if (n !== drawn) { drawn = n; draw(n / FPS) }
  request = requestAnimationFrame(tick)
}
function play() {
  cancelAnimationFrame(request)
  if (still.matches) draw(0)
  else request = requestAnimationFrame(tick)
}
function move(e: PointerEvent) {
  const box = canvas.value!.getBoundingClientRect()
  aim = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width))
  if (still.matches) draw(0)
}
const leave = () => { aim = null }
let sizes: ResizeObserver
onMounted(() => {
  play()
  sizes = new ResizeObserver(() => { if (still.matches) draw(0) })
  sizes.observe(canvas.value!)
  still.addEventListener('change', play)
  dark.addEventListener('change', play)
})
onUnmounted(() => { cancelAnimationFrame(request); sizes.disconnect(); still.removeEventListener('change', play); dark.removeEventListener('change', play) })
</script>

<template><canvas ref="canvas" class="scape" aria-hidden="true" :style="{ height: `${H * PIXEL}px` }" @pointermove="move" @pointerleave="leave" /></template>
