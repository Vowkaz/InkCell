<script setup lang="ts">
import { onMounted, onUnmounted, ref, useTemplateRef } from 'vue'
import { H, paint, sky } from './scape.ts'

/** Decoration only: the page's heading and text say everything it means. */
const small = matchMedia('(max-width: 600px)')
const pixel = ref(small.matches ? 2 : 3)
const resize = () => { pixel.value = small.matches ? 2 : 3 }
const FPS = 12
const canvas = useTemplateRef('canvas')
const still = matchMedia('(prefers-reduced-motion: reduce)')
let image: ImageData | undefined
let request = 0
let drawn = -1

function draw(seconds: number) {
  const el = canvas.value
  const g = el?.getContext('2d')
  if (!el || !g || !el.clientWidth) return
  const width = Math.max(100, Math.round(el.clientWidth / pixel.value))
  if (!image || image.width !== width) { el.width = width; el.height = H; image = g.createImageData(width, H) }
  paint(image.data, { width, seconds, ...sky(new Date()) })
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
let sizes: ResizeObserver
let clock: ReturnType<typeof setInterval>
onMounted(() => {
  play()
  sizes = new ResizeObserver(() => { if (still.matches) draw(0) })
  sizes.observe(canvas.value!)
  // Without the animation, the picture still has to keep up with the time.
  clock = setInterval(() => { if (still.matches) draw(0) }, 60_000)
  still.addEventListener('change', play)
  small.addEventListener('change', resize)
})
onUnmounted(() => { cancelAnimationFrame(request); clearInterval(clock); sizes.disconnect(); still.removeEventListener('change', play); small.removeEventListener('change', resize) })
</script>

<template><canvas ref="canvas" class="scape" aria-hidden="true" :style="{ height: `${H * pixel}px` }" /></template>
