/**
 * The start screen's landscape: a city whose windows are cells, over a lake ruled like a sheet.
 * Every pixel gets a tone from 0 to 1, and an 8x8 Bayer matrix turns tones into a few flat colours.
 */
export const H = 140
const HORIZON = 98
const BANK = 128

/** Dark to light, from the light theme's ink, carbon, rose-deep, rose and sheet. */
const DAY = [[25, 26, 44], [32, 41, 149], [116, 104, 190], [239, 185, 198], [249, 219, 226], [255, 255, 255]]
const NIGHT = [[14, 15, 30], [25, 26, 44], [32, 41, 149], [90, 88, 190], [166, 175, 255], [238, 238, 246]]
const SUN = [255, 228, 92]

const BAYER = (() => {
  let m = [[0]]
  for (let n = 1; n < 8; n *= 2) m = Array.from({ length: n * 2 }, (_, y) => Array.from({ length: n * 2 }, (_, x) => 4 * m[y % n][x % n] + [[0, 2], [3, 1]][y < n ? 0 : 1][x < n ? 0 : 1]))
  return Float32Array.from(m.flat(), v => (v + .5) / 64)
})()

const hash = (x: number, y = 0) => { const v = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return v - Math.floor(v) }
const smooth = (v: number) => v * v * (3 - 2 * v)
const clamp = (v: number) => Math.min(1, Math.max(0, v))
/** Noise runs several times per pixel, so its random values are drawn once. */
const GRAIN = Float32Array.from({ length: 65536 }, (_, i) => hash(i & 255, i >> 8))
const grain = (i: number, j: number) => GRAIN[(j & 255) << 8 | (i & 255)]
function noise(x: number, y: number) {
  const [i, j, u, v] = [Math.floor(x), Math.floor(y), smooth(x - Math.floor(x)), smooth(y - Math.floor(y))]
  return (grain(i, j) * (1 - u) + grain(i + 1, j) * u) * (1 - v) + (grain(i, j + 1) * (1 - u) + grain(i + 1, j + 1) * u) * v
}
const cloud = (x: number, y: number) => noise(x, y) * .55 + noise(x * 2.1, y * 2.1) * .3 + noise(x * 4.3, y * 4.3) * .15

/** InkCell, one character per stroke. */
const LETTERS = [
  '###.......#.....####.......#..#.',
  '.#........#....#...........#..#.',
  '.#..####..#..#.#......###..#..#.',
  '.#..#...#.#..#.#.....#...#.#..#.',
  '.#..#...#.###..#.....#####.#..#.',
  '.#..#...#.#..#.#.....#.....#..#.',
  '###.#...#.#..#..####..####.##.##',
]
/** Whether the name covers this pixel, with corners nibbled off so the strokes look drawn. */
function name(x: number, y: number, s: number) {
  const [c, r] = [Math.floor(x / s), Math.floor(y / s)]
  if (x < 0 || y < 0 || LETTERS[r]?.[c] !== '#') return false
  if (s < 3) return true
  const [u, v] = [x - c * s, y - r * s]
  if ((u && u !== s - 1) || (v && v !== s - 1)) return true
  const [dx, dy] = [u ? 1 : -1, v ? 1 : -1]
  return LETTERS[r][c + dx] === '#' || LETTERS[r + dy]?.[c] === '#'
}

/** Where the sun is at this local time: it crosses from 6h to 18h, and the moon takes the other half. */
export function sky(now: Date): { sun: number; night: boolean } {
  const hours = now.getHours() + now.getMinutes() / 60 + now.getSeconds() / 3600
  const night = hours < 6 || hours >= 18
  return { sun: ((hours + 18) % 12) / 12, night }
}

interface Tower { x: number; w: number; h: number; id: number; /** Roof: 0 flat, 1 stepped, 2 slanted, 3 mast, 4 the main tower. */ roof: number }
interface Layer { towers: Tower[]; /** Tower at each x, or -1 in a gap, and how high it reaches there. */ at: Int16Array; top: Float32Array }

function roofline({ w, h, roof }: Tower, u: number) {
  const off = Math.abs(u - (w - 1) / 2)
  if (roof === 1) return off > w * .3 ? h - 6 : h
  if (roof === 2) return h - (u / w) * 8
  if (roof === 3) return off < .6 ? h + 9 : h
  if (roof === 4) return off < 1.1 ? h + 10 : off < w * .16 ? h : off < w * .34 ? h * .8 : h * .56
  return h
}
function layer(W: number, seed: number, place: (n: number, x: number) => Tower & { gap: number }): Layer {
  const towers: Tower[] = []
  const at = new Int16Array(W).fill(-1)
  const top = new Float32Array(W)
  for (let x = -Math.floor(hash(seed) * 6), n = 0; x < W; n++) {
    const { gap, ...tower } = place(n, x)
    for (let u = Math.max(0, -x); u < tower.w && x + u < W; u++) { at[x + u] = n; top[x + u] = roofline(tower, u) }
    towers.push(tower)
    x += tower.w + gap
  }
  return { towers, at, top }
}
const hill = (x: number, middle: number, spread: number) => Math.exp(-(((x - middle) / spread) ** 2))

/** The skyline only depends on the width. It rises right of the middle, away from the name. */
function build(W: number) {
  let main = false
  const far = layer(W, 1, (n, x) => {
    if (!main && x > W * .69) { main = true; return { x, w: 19, h: 74, id: n, roof: 4, gap: 4 } }
    const w = 8 + Math.floor(hash(n, 2) * 9)
    const at = (x + w / 2) / W
    const h = Math.round(13 + hash(n, 3) * 17 + 30 * hill(at, .7, .14) + 20 * hill(at, .47, .09) + 18 * hill(at, .93, .09))
    return { x, w, h, id: n, roof: Math.floor(hash(n, 4) * 4), gap: hash(n, 5) > .45 ? 3 : 0 }
  })
  const near = layer(W, 2, (n, x) => {
    const w = 9 + Math.floor(hash(n, 12) * 13)
    return { x, w, h: Math.round(6 + hash(n, 13) * 13 + 8 * hill((x + w / 2) / W, 0, .14)), id: n + 500, roof: Math.floor(hash(n, 14) * 3), gap: hash(n, 15) > .6 ? 2 : 0 }
  })
  // Walkways cross the narrow gaps, where both neighbours are tall enough.
  const bridge = new Float32Array(W)
  for (let i = 0; i + 1 < far.towers.length; i++) {
    const [a, b] = [far.towers[i], far.towers[i + 1]]
    const y = Math.round(Math.min(a.h, b.h) * (.5 + hash(i, 6) * .2))
    if (y > 20) for (let x = Math.max(0, a.x + a.w); x < Math.min(W, b.x); x++) bridge[x] = y
  }
  return { far, near, bridge }
}
let city: { W: number; made: ReturnType<typeof build> } | undefined

/** Tones above 1 are painted as light: windows, and the lamps on the roofs. */
const LAMP = 9

export interface View { width: number; seconds: number; /** 0 to 1 across the picture. */ sun: number; night: boolean }

export function paint(px: Uint8ClampedArray, { width: W, seconds: t, sun, night }: View) {
  const ramp = night ? NIGHT : DAY
  const sunX = 12 + sun * (W - 24)
  const sunY = HORIZON - Math.sin(sun * Math.PI) * 72
  const radius = 14
  if (city?.W !== W) city = { W, made: build(W) }
  const { far, near, bridge } = city.made
  // Windows light up through the evening, and go out towards the morning.
  const awake = night ? .16 + .4 * Math.sin(sun * Math.PI) : 0

  const scale = Math.min(4, Math.max(2, Math.floor(W / 80)))

  const above = (x: number, y: number): number => {
    const up = HORIZON - y
    const i = Math.floor(x)
    for (const front of [true, false]) {
      const { towers, at, top } = front ? near : far
      if (at[i] < 0 || up > top[i]) continue
      const tower = towers[at[i]]
      const u = i - tower.x
      if (tower.roof >= 3 && up > tower.h) return up > top[i] - 2 && Math.sin(t * 1.4 + tower.id * 2) > 0 ? LAMP : front ? .12 : .24
      const side = Math.sign(sunX - x) * (u < tower.w / 2 ? -1 : 1)
      const wall = front ? (night ? .1 : .15) + side * .03 : (night ? .2 : .32) + (up / tower.h) * .14 + (hash(tower.id, 7) - .5) * .1 + side * .07
      if (up > top[i] - 1) return wall + (front ? .1 : .16)
      const [col, floor] = [Math.floor(u / 3), Math.floor(up / 4)]
      const pane = u % 3 !== 0 && u < tower.w - 1 && Math.floor(up) % 4 > 1 && up > 3
      if (!pane) return wall
      const v = hash(tower.id * 13 + col, floor * 7 + 1)
      if (v < awake) return v < awake * .3 ? LAMP : front ? .62 : .78
      return wall + (night ? -.06 : front ? .07 : .15)
    }
    if (bridge[i] && up <= bridge[i] && up > bridge[i] - 3) return night ? (up > bridge[i] - 1 ? .3 : .7) : .3
    const glow = Math.exp(-Math.hypot(x - sunX, y - sunY) / 34) * .3
    const puff = cloud(x / 34 - t * .035, y / 11)
    const sky = (night ? .12 : .47) + (y / HORIZON) * (night ? .3 : .3) + glow
    if (night && hash(x, y) > .9965) return .95
    return puff > .57 && y > 14 ? sky + clamp((puff - .57) * 5) * (night ? .18 : .4) : sky
  }

  for (let y = 0, at = 0; y < H; y++) for (let x = 0; x < W; x++, at += 4) {
    const limit = BAYER[(y & 7) * 8 + (x & 7)]
    let tone: number
    let gold = 0
    const bankTop = BANK + Math.sin(x * .045) * 3 + noise(x * .5, 1) * 5
    if (y < HORIZON) {
      tone = above(x, y)
      const up = HORIZON - y
      if (tone === LAMP) gold = 1
      else if (up > far.top[x] && up > near.top[x] && !(up <= bridge[x] && up > bridge[x] - 3) && Math.hypot(x - sunX, y - sunY) < radius) gold = 1
    } else if (y < bankTop) {
      // The lake mirrors what is above it, shaken sideways, with the ruling of a sheet in perspective.
      const depth = (y - HORIZON) / (BANK - HORIZON)
      const shake = Math.sin(y * 1.7 + t * 2.2) * (1 + depth * 4) + (noise(x * .08, y * .9 + t * .7) - .5) * 8
      const mirrored = above(clamp((x + shake) / W) * (W - 1), HORIZON - 1 - (y - HORIZON) * 2.1)
      if (mirrored === LAMP) gold = .7
      tone = Math.min(1, mirrored) * .82 + .02
      const z = 1 / (depth + .14)
      const across = Math.abs(((x - W / 2) * z / 46) % 1)
      const along = (z * 2.2 + t * .1) % 1
      if (across < z * .021 || across > 1 - z * .021 || along < .1 * z * .35) tone += .2
      const path = Math.abs(x - sunX) / (5 + depth * 26)
      if (path < 1 && noise(x * .14, y * 1.1 - t * 1.8) > .38 + path * .4) gold = .95
    } else {
      tone = y - bankTop < 1.5 ? .12 : .02
    }
    let color = gold && (gold === 1 || limit < gold) ? SUN : ramp[Math.min(ramp.length - 1, Math.floor(clamp(tone) * (ramp.length - 1) + limit))]
    if (name(x - 14, y - 14, scale)) color = night ? NIGHT[5] : DAY[5]
    else if (name(x - 15, y - 15, scale) || name(x - 16, y - 16, scale)) color = ramp[0]
    px[at] = color[0]; px[at + 1] = color[1]; px[at + 2] = color[2]; px[at + 3] = 255
  }
}
