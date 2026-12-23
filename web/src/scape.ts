/**
 * The start screen's landscape: mountains made of chart columns, over a lake ruled like a sheet.
 * Every pixel gets a tone from 0 to 1, and an 8x8 Bayer matrix turns tones into a few flat colours.
 */
export const H = 156
const HORIZON = 98
const BANK = 128
const COLUMN = 7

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
function noise(x: number, y: number) {
  const [i, j, u, v] = [Math.floor(x), Math.floor(y), smooth(x - Math.floor(x)), smooth(y - Math.floor(y))]
  return (hash(i, j) * (1 - u) + hash(i + 1, j) * u) * (1 - v) + (hash(i, j + 1) * (1 - u) + hash(i + 1, j + 1) * u) * v
}
const cloud = (x: number, y: number) => noise(x, y) * .55 + noise(x * 2.1, y * 2.1) * .3 + noise(x * 4.3, y * 4.3) * .15

const LETTERS = ['.####.#...#.#####.#####.#####..####', '#.....#...#.#.....#.......#...#....', '#.....#...#.#.....#.......#...#....', '.###..#####.####..####....#....###.', '....#.#...#.#.....#.......#.......#', '....#.#...#.#.....#.......#.......#', '####..#...#.#####.#####...#...####.']
/** Whether the name covers this pixel, with corners nibbled off so the strokes look drawn. */
function name(x: number, y: number, s: number) {
  const [c, r] = [Math.floor(x / s), Math.floor(y / s)]
  if (x < 0 || y < 0 || LETTERS[r]?.[c] !== '#') return false
  const [u, v] = [x - c * s, y - r * s]
  if ((u && u !== s - 1) || (v && v !== s - 1)) return true
  const [dx, dy] = [u ? 1 : -1, v ? 1 : -1]
  return LETTERS[r][c + dx] === '#' || LETTERS[r + dy]?.[c] === '#'
}

export interface View { width: number; seconds: number; /** 0 to 1 across the picture. */ sun: number; night: boolean }

export function paint(px: Uint8ClampedArray, { width: W, seconds: t, sun, night }: View) {
  const ramp = night ? NIGHT : DAY
  const sunX = 12 + sun * (W - 24)
  const sunY = 62 - Math.sin(sun * Math.PI) * 36
  const radius = 14
  // Column heights of the two ridges. The peak sits right of the middle, away from the name.
  const columns = Math.ceil(W / COLUMN) + 1
  const far = Array.from({ length: columns }, (_, c) => { const x = c * COLUMN / W; return Math.round(12 + 50 * Math.exp(-(((x - .7) / .13) ** 2)) + 26 * Math.exp(-(((x - .47) / .1) ** 2)) + 20 * Math.exp(-(((x - .95) / .09) ** 2)) + hash(c, 3) * 11) })
  const near = Array.from({ length: columns }, (_, c) => Math.round(5 + 15 * noise(c * .28, 9) + hash(c, 5) * 5 + 12 * Math.exp(-(((c * COLUMN / W) / .14) ** 2))))
  const scale = Math.min(4, Math.max(2, Math.floor(W / 80)))
  const count = Math.min(24, Math.floor((W - 24) / 9))
  const pitch = (W - 24) / count
  const chosen = Math.min(count - 1, Math.floor(sun * count))

  const above = (x: number, y: number): number => {
    const c = Math.floor(x / COLUMN)
    const edge = ((x % COLUMN) + COLUMN) % COLUMN
    const toSun = Math.sign(sunX - x)
    const face = edge === 0 ? -.16 : (edge < COLUMN / 2 ? -toSun : toSun) * .09
    if (HORIZON - y <= near[c]) return .17 + face * .6 + (1 - (HORIZON - y) / near[c]) * .08
    if (HORIZON - y <= far[c]) {
      const up = (HORIZON - y) / far[c]
      const snow = far[c] > 46 && up > .72 + hash(c, 8) * .12
      return (snow ? .86 : .3 + up * .2) + face
    }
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
      const c = Math.floor(x / COLUMN)
      const open = HORIZON - y > Math.max(far[c], near[c])
      if (open && Math.hypot(x - sunX, y - sunY) < radius) gold = 1
    } else if (y < bankTop) {
      // The lake mirrors what is above it, shaken sideways, with the ruling of a sheet in perspective.
      const depth = (y - HORIZON) / (BANK - HORIZON)
      const shake = Math.sin(y * 1.7 + t * 2.2) * (1 + depth * 4) + (noise(x * .08, y * .9 + t * .7) - .5) * 8
      tone = above(clamp((x + shake) / W) * (W - 1), HORIZON - 1 - (y - HORIZON) * 2.1) * .82 + .02
      const z = 1 / (depth + .14)
      const across = Math.abs(((x - W / 2) * z / 46) % 1)
      const along = (z * 2.2 + t * .1) % 1
      if (across < z * .021 || across > 1 - z * .021 || along < .1 * z * .35) tone += .2
      const path = Math.abs(x - sunX) / (5 + depth * 26)
      if (path < 1 && noise(x * .14, y * 1.1 - t * 1.8) > .38 + path * .4) gold = .95
    } else {
      tone = y - bankTop < 1.5 ? .12 : .02
      // A chart on the shore. The column under the sun is the one being changed.
      const i = Math.floor((x - 12) / pitch)
      const inBar = i >= 0 && i < count && (x - 12) - i * pitch < pitch - 3
      if (inBar) {
        const reach = Math.exp(-(((i + .5) / count - sun) ** 2) * 60)
        const height = 4 + noise(i * .6, 4) * 9 + reach * 7 + Math.sin(t * 1.3 + i * .7)
        if (H - 5 - y < height && y < H - 5) { if (i === chosen) gold = 1; else tone = .42 + reach * .35 }
      }
    }
    let color = gold && (gold === 1 || limit < gold) ? SUN : ramp[Math.min(ramp.length - 1, Math.floor(clamp(tone) * (ramp.length - 1) + limit))]
    if (name(x - 14, y - 14, scale)) color = night ? NIGHT[5] : DAY[5]
    else if (name(x - 15, y - 15, scale) || name(x - 16, y - 16, scale)) color = ramp[0]
    px[at] = color[0]; px[at + 1] = color[1]; px[at + 2] = color[2]; px[at + 3] = 255
  }
}
