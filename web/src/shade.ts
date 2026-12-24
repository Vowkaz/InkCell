/**
 * Cell colours are chosen for white paper. On the dark sheet they are redrawn: same hue, other lightness.
 * This is only for the screen. The workbook and the exported file keep the original colours.
 */
type Lab = { l: number; c: number; h: number }

const SHEET = '#15161f'
const linear = (v: number) => (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
const gamma = (v: number) => (v <= .0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - .055)
const rgb = (hex: string) => [1, 3, 5].map(i => linear(parseInt(hex.slice(i, i + 2), 16) / 255))

/** OKLCH, where equal steps of lightness look equal in every hue. */
function toLab(hex: string): Lab {
  const [r, g, b] = rgb(hex)
  const x = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459929 * b)
  const y = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b)
  const z = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b)
  const A = 1.9779984951 * x - 2.428592205 * y + .4505937099 * z
  const B = .0259040371 * x + .7827717662 * y - .808675766 * z
  return { l: .2104542553 * x + .793617785 * y - .0040720468 * z, c: Math.hypot(A, B), h: Math.atan2(B, A) }
}
/** The screen cannot show every colour, so chroma drops until this one fits. */
function toHex({ l, c, h }: Lab): string {
  for (; ; c = c < .004 ? 0 : c - .004) {
    const A = c * Math.cos(h), B = c * Math.sin(h)
    const x = (l + .3963377774 * A + .2158037573 * B) ** 3
    const y = (l - .1055613458 * A - .0638541728 * B) ** 3
    const z = (l - .0894841775 * A - 1.291485548 * B) ** 3
    const out = [4.0767416621 * x - 3.3077115913 * y + .2309699292 * z, -1.2684380046 * x + 2.6097574011 * y - .3413193965 * z, -.0041960863 * x - .7034186147 * y + 1.707614701 * z]
    if (c === 0 || out.every(v => v > -.001 && v < 1.001)) return `#${out.map(v => Math.round(gamma(Math.min(1, Math.max(0, v))) * 255).toString(16).padStart(2, '0')).join('')}`
  }
}
export function contrast(a: string, b: string): number {
  const [x, y] = [a, b].map(v => { const [r, g, b] = rgb(v); return r * .2126 + g * .7152 + b * .0722 + .05 })
  return Math.max(x, y) / Math.min(x, y)
}

const kept = new Map<string, string>()
function once(key: string, make: () => string): string {
  let v = kept.get(key)
  if (!v) kept.set(key, v = make())
  return v
}

/** Pale fills become deep ones, a step above the sheet. Dark fills, such as headers, stay and never sink into it. */
export const darkFill = (hex: string) => once(hex, () => {
  const { l, c, h } = toLab(hex)
  if (l < .5) return toHex({ l: Math.max(l, .36), c, h })
  return toHex({ l: Math.min(.5, .21 + (1 - l) * .6 + Math.min(c, .06)), c: Math.min(c * 1.8, .1), h })
})
/** Dark text becomes light, and always readable on what is behind it. `fill` is the colour on screen. */
export const darkText = (hex: string, fill = SHEET) => once(`${hex} ${fill}`, () => {
  const { l, c, h } = toLab(hex)
  for (let to = Math.max(l, .95 - l * .5); ; to += .02) {
    const out = toHex({ l: Math.min(to, 1), c, h })
    if (to >= 1 || contrast(out, fill) >= 4.5) return out
  }
})
/** A bar or line keeps its hue and becomes light enough to stand out on the dark sheet. */
export const darkMark = (hex: string) => once(`mark ${hex}`, () => {
  const { l, c, h } = toLab(hex)
  for (let to = l; ; to += .02) {
    const out = toHex({ l: Math.min(to, 1), c, h })
    if (to >= 1 || contrast(out, SHEET) >= 3) return out
  }
})
