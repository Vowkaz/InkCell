import { computed, onMounted, onUnmounted, reactive, type Ref, ref } from 'vue'

type Point = { x: number; y: number }
type Size = { w: number; h: number }
const GAP = 8
/** Where the window starts: the bottom right corner, clear of the scrollbars, the tabs and the settings. */
const CORNER = { x: 24, y: 104 }

/** Keeps the whole window on the screen, whatever its size is now. */
export function place(at: Point | null, size: { w: number; h: number }, screen: { w: number; h: number }): Point {
  const fit = (v: number, room: number) => Math.round(Math.max(GAP, Math.min(v, room - GAP)))
  return {
    x: fit(at?.x ?? screen.w - size.w - CORNER.x, screen.w - size.w),
    y: fit(at?.y ?? screen.h - size.h - CORNER.y, screen.h - size.h),
  }
}

/** Small enough to leave the sheet in view, and still show the message box and some of the conversation. */
const LEAST = { w: 360, h: 400 }
/** The sides a handle moves: one letter for an edge, two for a corner. */
export const edges = ['n', 's', 'e', 'w', 'ne', 'sw', 'se', 'nw'] as const
export type Edge = typeof edges[number]

/** Moves the sides of the window by a distance. The opposite sides stay where they are. */
export function stretch(from: Point & Size, edge: Edge, by: Point, screen: Size): Point & Size {
  const side = (start: number, length: number, before: boolean, after: boolean, d: number, least: number, room: number) => {
    const end = start + length
    const most = before ? end - GAP : room - GAP - start
    const now = before || after ? Math.round(Math.max(Math.min(least, most), Math.min(length + (before ? -d : d), most))) : length
    return { start: before ? end - now : start, length: now }
  }
  const x = side(from.x, from.w, edge.includes('w'), edge.includes('e'), by.x, LEAST.w, screen.w)
  const y = side(from.y, from.h, edge.includes('n'), edge.includes('s'), by.y, LEAST.h, screen.h)
  return { x: x.start, y: y.start, w: x.length, h: y.length }
}

function read(): { at: Point | null; box: Size | null; min: boolean } {
  try {
    const { at, box, min } = JSON.parse(localStorage.getItem('chat') ?? '{}')
    return { at: Number.isFinite(at?.x) && Number.isFinite(at?.y) ? { x: at.x, y: at.y } : null, box: box?.w > 0 && box?.h > 0 ? { w: box.w, h: box.h } : null, min: min === true }
  } catch { return { at: null, box: null, min: false } }
}

const arrow = (e: KeyboardEvent) => ({ ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] } as Record<string, number[]>)[e.key]

/** The conversation as a window that moves, folds and changes size. On a narrow screen it fills its own page, and none of this applies. */
export function useFloat(el: Readonly<Ref<HTMLElement | null>>) {
  const saved = read()
  const wide = matchMedia('(min-width: 861px)')
  const floating = ref(wide.matches)
  const min = ref(saved.min)
  const at = ref(saved.at)
  /** The size the person chose. Without one, the style sheet decides. */
  const box = ref(saved.box)
  const size = reactive({ w: 0, h: 0 })
  const screen = reactive({ w: innerWidth, h: innerHeight })
  const spot = computed(() => place(at.value, size, screen))
  const save = () => { try { localStorage.setItem('chat', JSON.stringify({ at: at.value, box: box.value, min: min.value })) } catch { /* only a convenience */ } }

  let grip: Point | null = null
  function down(e: PointerEvent) {
    if (!floating.value || e.button !== 0) return
    grip = { x: e.clientX - spot.value.x, y: e.clientY - spot.value.y };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  function drag(e: PointerEvent) { if (grip) at.value = place({ x: e.clientX - grip.x, y: e.clientY - grip.y }, size, screen) }
  function drop() { if (grip) { grip = null; save() } }
  function nudge(e: KeyboardEvent) {
    const step = arrow(e)
    if (!step || !floating.value) return
    e.preventDefault()
    at.value = place({ x: spot.value.x + step[0] * 24, y: spot.value.y + step[1] * 24 }, size, screen)
    save()
  }
  let pull: { edge: Edge; from: Point & Size; x: number; y: number } | null = null
  function resize(from: Point & Size, edge: Edge, by: Point) {
    const { x, y, w, h } = stretch(from, edge, by, screen)
    at.value = { x, y }
    box.value = { w, h }
    // Known at once, or the window would be placed by its old size for a moment.
    Object.assign(size, { w, h })
  }
  function hold(e: PointerEvent, edge: Edge) {
    if (e.button !== 0) return
    pull = { edge, from: { ...spot.value, ...size }, x: e.clientX, y: e.clientY };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  function stretchTo(e: PointerEvent) { if (pull) resize(pull.from, pull.edge, { x: e.clientX - pull.x, y: e.clientY - pull.y }) }
  function release() { if (pull) { pull = null; save() } }
  /** Arrows on the corner move that corner. */
  function grow(e: KeyboardEvent) {
    const step = arrow(e)
    if (!step) return
    e.preventDefault()
    resize({ ...spot.value, ...size }, 'nw', { x: step[0] * 24, y: step[1] * 24 })
    save()
  }
  function resetSize() { box.value = null; save() }

  function toggle() { min.value = !min.value; save() }

  const measure = () => { size.w = el.value!.offsetWidth; size.h = el.value!.offsetHeight }
  const onScreen = () => { screen.w = innerWidth; screen.h = innerHeight; floating.value = wide.matches }
  let sizes: ResizeObserver
  onMounted(() => { measure(); sizes = new ResizeObserver(measure); sizes.observe(el.value!); addEventListener('resize', onScreen) })
  onUnmounted(() => { sizes.disconnect(); removeEventListener('resize', onScreen) })
  const folded = computed(() => floating.value && min.value)
  /** Position and size, for the style of the window. A saved size never goes over the screen it is on now. */
  const frame = computed(() => (floating.value ? {
    left: `${spot.value.x}px`, top: `${spot.value.y}px`,
    ...(box.value && { width: `${Math.min(box.value.w, screen.w - 2 * GAP)}px`, ...(!min.value && { height: `${Math.min(box.value.h, screen.h - 2 * GAP)}px` }) }),
  } : undefined))
  return { floating, folded, frame, down, drag, drop, nudge, toggle, hold, stretchTo, release, grow, resetSize }
}
