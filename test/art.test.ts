import { expect, it } from 'vitest'
import { phases, sprites } from '../web/src/art.ts'
import { H, paint, sky } from '../web/src/scape.ts'

it('paints the landscape in a few flat colours, at any width', () => {
  for (const night of [false, true]) for (const width of [100, 347]) for (const sun of [0, 1]) {
    const px = new Uint8ClampedArray(width * H * 4)
    paint(px, { width, seconds: 3, sun, night })
    const colors = new Set<string>()
    for (let i = 0; i < px.length; i += 4) { expect(px[i + 3]).toBe(255); colors.add(`${px[i]},${px[i + 1]},${px[i + 2]}`) }
    expect(colors.size).toBeLessThanOrEqual(7)
    expect(colors).toContain('255,228,92')
  }
})
it('lights more windows at midnight than at dusk', () => {
  const lit = (sun: number) => {
    const px = new Uint8ClampedArray(347 * H * 4)
    paint(px, { width: 347, seconds: 0, sun, night: true })
    let n = 0
    // The right side of the city, clear of the moon in both cases.
    for (let y = 60; y < 98; y++) for (let x = 200; x < 347; x++) { const i = (y * 347 + x) * 4; if (px[i] > 160) n++ }
    return n
  }
  expect(lit(.5)).toBeGreaterThan(lit(0) * 1.5)
})
it('puts the sun and the moon where the local time says', () => {
  const at = (h: number, m = 0) => sky(new Date(2026, 5, 15, h, m))
  expect(at(6)).toEqual({ sun: 0, night: false })
  expect(at(12)).toEqual({ sun: .5, night: false })
  expect(at(17, 59).sun).toBeCloseTo(1, 2)
  expect(at(17, 59).night).toBe(false)
  expect(at(18)).toEqual({ sun: 0, night: true })
  expect(at(0)).toEqual({ sun: .5, night: true })
  expect(at(5, 59).sun).toBeCloseTo(1, 2)
  expect(at(5, 59).night).toBe(true)
})
it('draws a 3D sheet for every step, inside its frame', () => {
  for (const scene of Object.values(phases)) for (const t of [0, 2.5, 9]) {
    const at = scene.frame(t)
    let filled = 0
    for (let y = 0; y < scene.rows; y++) for (let x = 0; x < scene.cols; x++) {
      const dot = at(x, y)
      if (!dot) continue
      filled++
      expect(dot.ch).toHaveLength(1)
      expect(x > 0 && x < scene.cols - 1).toBe(true)
    }
    expect(filled).toBeGreaterThan(200)
  }
})
it('has sprites with even rows', () => { for (const rows of Object.values(sprites)) expect(new Set(rows.map(r => r.length)).size).toBe(1) })
