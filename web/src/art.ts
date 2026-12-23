import type { Phase } from '../../shared/types.ts'

/** Art made of a grid of cells, like the sheet. Each cell holds one ASCII character. */
export interface Dot { ch: string; ink: Ink; alpha?: number; bg?: Ink }
export type Ink = 'carbon' | 'ink' | 'ink-soft' | 'canary' | 'alert'
export interface Scene {
  cols: number
  rows: number
  /** Height of a cell divided by its width. */
  ratio: number
  /** Prepares one moment in time and returns what each cell shows. */
  frame: (seconds: number) => (x: number, y: number) => Dot | null
}

const shade = (ramp: string, v: number) => ramp[Math.min(ramp.length - 1, Math.max(0, Math.floor(v * ramp.length)))]
const noise = (n: number) => { const v = Math.sin(n * 127.1) * 43758.5453; return v - Math.floor(v) }

const N = 4
const GAP = .09
interface Bar { h: number; bg?: Ink; ink?: Ink }

/**
 * A sheet in 3D: every cell is a bar. One ray per character is tested against the boxes,
 * and the side it hits picks the character, from light to dense.
 */
function sheet3d(cols: number, rows: number, bar: (c: number, r: number, t: number) => Bar): Scene {
  const ratio = 1.75
  return { cols, rows, ratio, frame(t) {
    const yaw = t * .35 + .5
    const pitch = .62
    const [sa, ca, sp, cp] = [Math.sin(yaw), Math.cos(yaw), Math.sin(pitch), Math.cos(pitch)]
    const right = [ca, 0, -sa]
    const up = [-sa * sp, cp, -ca * sp]
    const into = [-sa * cp, -sp, -ca * cp]
    // The light stays with the viewer, up and to the left, so the sides change as it turns.
    const light = right.map((v, i) => -.55 * v + .62 * up[i] - .56 * into[i])
    const unit = (N * 1.72) / Math.min(cols, rows * ratio * 1.12)
    const boxes: { lo: number[]; hi: number[]; look: Bar }[] = [{ lo: [-N / 2 - .2, -.35, -N / 2 - .2], hi: [N / 2 + .2, 0, N / 2 + .2], look: { h: 0, ink: 'ink-soft' } }]
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
      const look = bar(c, r, t)
      boxes.push({ lo: [c - N / 2 + GAP, 0, r - N / 2 + GAP], hi: [c - N / 2 + 1 - GAP, Math.max(.06, look.h), r - N / 2 + 1 - GAP], look })
    }
    return (x, y) => {
      const u = (x - cols / 2 + .5) * unit
      const v = (rows / 2 - y - .5) * unit * ratio + .5
      const from = right.map((a, i) => a * u + up[i] * v - into[i] * 20)
      let near = Infinity
      let axis = 0
      let hit: Bar | null = null
      for (const { lo, hi, look } of boxes) {
        let [enter, leave, side] = [-Infinity, Infinity, 0]
        for (let i = 0; i < 3; i++) {
          const d = Math.abs(into[i]) < 1e-6 ? 1e-6 : into[i]
          const [p, q] = [(lo[i] - from[i]) / d, (hi[i] - from[i]) / d]
          if (Math.min(p, q) > enter) { enter = Math.min(p, q); side = i }
          leave = Math.min(leave, Math.max(p, q))
        }
        if (enter < leave && enter < near) { near = enter; axis = side; hit = look }
      }
      if (!hit) return null
      const facing = -Math.sign(into[axis]) * light[axis]
      const height = from[1] + into[1] * near
      const v3 = axis === 1 ? .16 + .05 * Math.sin(height) : .95 - .62 * Math.max(0, facing) - .07 * height
      return { ch: shade('.:-=+*#%@', v3), ink: hit.bg ? 'ink' : hit.ink ?? 'carbon', bg: hit.bg }
    }
  } }
}

const resting = (c: number, r: number) => .3 + noise(c * 7 + r * 13 + 2) * 1.5
const ease = (v: number) => { const x = Math.min(1, Math.max(0, v)); return x * x * (3 - 2 * x) }
const rolling = (c: number, r: number, t: number) => 1 + .7 * Math.sin(c * .8 + r * .55 - t * 2.2)

/** One movement per step, so the wait shows which step it is. */
export const phases: Record<Phase, Scene> = {
  writing: sheet3d(64, 23, (c, r, t) => ({ h: resting(c, r) * ease(((t * 6) % (N * N + 6)) - (r * N + c)) })),
  // Row after row comes in, like lines being read.
  reading: sheet3d(64, 23, (c, r, t) => { const at = Math.floor(t * 1.6) % (N + 1); return { h: r < at ? resting(c, r) * .6 : r === at ? .5 + 1.2 * ease((t * 1.6) % 1) : .06 } }),
  // One tall column goes over the sheet, cell by cell.
  searching: sheet3d(64, 23, (c, r, t) => { const at = Math.floor(t * 5) % (N * N); return { h: r * N + c === at ? 2.6 : resting(c, r) * .5 } }),
  running: sheet3d(64, 23, (c, r, t) => ({ h: rolling(c, r, t * 2) })),
  checking: sheet3d(64, 23, (c, r, t) => ({ h: resting(c, r), ...(r * N + c < (t * 8) % (N * N + 6) && { bg: 'canary' as const }) })),
  fixing: sheet3d(64, 23, (c, r, t) => {
    const n = noise(c * 5 + r * 11)
    if (n > .35) return { h: resting(c, r) }
    const good = (t * .6 + n * 4) % 2 > 1
    return { h: resting(c, r) * (good ? 1 : .5 + .3 * Math.sin(t * 14)), ...(good ? { bg: 'canary' as const } : { ink: 'alert' as const }) }
  }),
}

/** Pixel drawings. Letters are tokens: c carbon, y canary, r rose-deep, w sheet, k ink, a alert. */
export const sprites = {
  mark: [
    'wwwwww...',
    'wrrrrrr..',
    'wrrrrrr..',
    'wrryyyyyy',
    'wrryyyyyy',
    'wrryycccc',
    '.rryycccc',
    '...yycccc',
    '...yycccc',
  ],
  check: ['......c', '.....cc', 'c...cc.', 'cc.cc..', '.ccc...', '..c....'],
  cross: ['a...a', '.a.a.', '..a..', '.a.a.', 'a...a'],
  /** A sheet of paper waiting for something to do. */
  idle: [
    '..cccccccccc....',
    '..cwwwwwwwwcc...',
    '..cwwwwwwwwcwc..',
    '..cwwwwwwwwcccc.',
    '..cwwwwwwwwwwwc.',
    '..cwwkwwwwkwwwc.',
    '..cwwkwwwwkwwwc.',
    '..cwwwwwwwwwwwc.',
    'c.cwwwwkkwwwwwc.',
    '.ccwwwwwwwwwwwcc',
    '..cwcccccccccwc.',
    '..cwcyycwwcwcwc.',
    '..cwcccccccccwc.',
    '..cwcwwcwwcwcwc.',
    '..cwcccccccccwc.',
    '..cwwwwwwwwwwwc.',
    '..ccccccccccccc.',
    '....cc....cc....',
  ],
} satisfies Record<string, string[]>
