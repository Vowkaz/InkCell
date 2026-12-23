import { expect, it } from 'vitest'
import { phases, sprites } from '../web/src/art.ts'
import { H, paint } from '../web/src/scape.ts'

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
