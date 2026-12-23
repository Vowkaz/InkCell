import { computed, onMounted, onUnmounted, reactive, type Ref, ref } from 'vue'

type Point = { x: number; y: number }
const GAP = 8
/** Where the window starts: the bottom right corner, clear of the scrollbars and the tabs. */
const CORNER = { x: 24, y: 64 }

/** Keeps the whole window on the screen, whatever its size is now. */
export function place(at: Point | null, size: { w: number; h: number }, screen: { w: number; h: number }): Point {
  const fit = (v: number, room: number) => Math.round(Math.max(GAP, Math.min(v, room - GAP)))
  return {
    x: fit(at?.x ?? screen.w - size.w - CORNER.x, screen.w - size.w),
    y: fit(at?.y ?? screen.h - size.h - CORNER.y, screen.h - size.h),
  }
}

function read(): { at: Point | null; min: boolean } {
  try {
    const { at, min } = JSON.parse(localStorage.getItem('chat') ?? '{}')
    return { at: Number.isFinite(at?.x) && Number.isFinite(at?.y) ? { x: at.x, y: at.y } : null, min: min === true }
  } catch { return { at: null, min: false } }
}

/** The conversation as a window that moves and folds. On a narrow screen it fills its own page, and none of this applies. */
export function useFloat(el: Readonly<Ref<HTMLElement | null>>) {
  const saved = read()
  const wide = matchMedia('(min-width: 861px)')
  const floating = ref(wide.matches)
  const min = ref(saved.min)
  const at = ref(saved.at)
  const size = reactive({ w: 0, h: 0 })
  const screen = reactive({ w: innerWidth, h: innerHeight })
  const spot = computed(() => place(at.value, size, screen))
  const save = () => { try { localStorage.setItem('chat', JSON.stringify({ at: at.value, min: min.value })) } catch { /* only a convenience */ } }

  let grip: Point | null = null
  function down(e: PointerEvent) {
    if (!floating.value || e.button !== 0) return
    grip = { x: e.clientX - spot.value.x, y: e.clientY - spot.value.y };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  function drag(e: PointerEvent) { if (grip) at.value = place({ x: e.clientX - grip.x, y: e.clientY - grip.y }, size, screen) }
  function drop() { if (grip) { grip = null; save() } }
  function nudge(e: KeyboardEvent) {
    const step = ({ ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] } as Record<string, number[]>)[e.key]
    if (!step || !floating.value) return
    e.preventDefault()
    at.value = place({ x: spot.value.x + step[0] * 24, y: spot.value.y + step[1] * 24 }, size, screen)
    save()
  }
  function toggle() { min.value = !min.value; save() }

  const measure = () => { size.w = el.value!.offsetWidth; size.h = el.value!.offsetHeight }
  const onScreen = () => { screen.w = innerWidth; screen.h = innerHeight; floating.value = wide.matches }
  let sizes: ResizeObserver
  onMounted(() => { measure(); sizes = new ResizeObserver(measure); sizes.observe(el.value!); addEventListener('resize', onScreen) })
  onUnmounted(() => { sizes.disconnect(); removeEventListener('resize', onScreen) })
  return { floating, folded: computed(() => floating.value && min.value), spot, down, drag, drop, nudge, toggle }
}
