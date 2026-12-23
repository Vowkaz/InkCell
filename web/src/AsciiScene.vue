<script setup lang="ts">
import { onMounted, onUnmounted, useTemplateRef, watch } from 'vue'
import type { Ink, Scene } from './art.ts'

/** Draws a scene on a canvas. Decoration only: whatever it means must also be written as text next to it. */
const props = defineProps<{ scene: Scene; size: number }>()
const canvas = useTemplateRef('canvas')
const FPS = 14
const still = matchMedia('(prefers-reduced-motion: reduce)')
let frame = 0
let drawn = -1
const start = performance.now()

function draw(seconds: number) {
  const el = canvas.value
  const g = el?.getContext('2d')
  if (!el || !g) return
  const { scene, size } = props
  const scale = Math.max(1, Math.ceil(devicePixelRatio))
  const tall = size * scene.ratio
  const [w, h] = [scene.cols * size * scale, Math.round(scene.rows * tall * scale)]
  if (el.width !== w || el.height !== h) { el.width = w; el.height = h }
  const css = getComputedStyle(el)
  const color = (name: Ink) => css.getPropertyValue(`--${name}`)
  g.setTransform(scale, 0, 0, scale, 0, 0)
  g.clearRect(0, 0, w, h)
  g.font = `600 ${size * (scene.ratio > 1 ? 1.6 : 1.15)}px ui-monospace, Menlo, Consolas, monospace`
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  const at = scene.frame(seconds)
  for (let y = 0; y < scene.rows; y++) for (let x = 0; x < scene.cols; x++) {
    const dot = at(x, y)
    if (!dot) continue
    g.globalAlpha = 1
    if (dot.bg) { g.fillStyle = color(dot.bg); g.fillRect(x * size, y * tall, size + .5, tall + .5) }
    g.globalAlpha = dot.alpha ?? 1
    g.fillStyle = color(dot.ink)
    g.fillText(dot.ch, (x + .5) * size, (y + .55) * tall)
  }
}
function tick(now: number) {
  const n = Math.floor((now - start) / 1000 * FPS)
  if (n !== drawn) { drawn = n; draw(n / FPS) }
  frame = requestAnimationFrame(tick)
}
/** With reduced motion, one frame from the middle of the animation. */
function play() {
  cancelAnimationFrame(frame)
  if (still.matches) draw(2.2)
  else frame = requestAnimationFrame(tick)
}
const scheme = matchMedia('(prefers-color-scheme: dark)')
onMounted(() => { play(); still.addEventListener('change', play); scheme.addEventListener('change', play) })
onUnmounted(() => { cancelAnimationFrame(frame); still.removeEventListener('change', play); scheme.removeEventListener('change', play) })
watch(() => props.scene, play)
</script>

<template><canvas ref="canvas" class="ascii" aria-hidden="true" :style="{ width: `${scene.cols * size}px`, aspectRatio: `${scene.cols} / ${scene.rows * scene.ratio}` }" /></template>
