import { expect, it } from 'vitest'
import { place } from '../web/src/float.ts'

const screen = { w: 1200, h: 800 }, open = { w: 400, h: 600 }, folded = { w: 400, h: 52 }

it('starts in the bottom right corner, clear of the tabs', () => {
  expect(place(null, open, screen)).toEqual({ x: 776, y: 136 })
})
it('keeps the window on the screen', () => {
  expect(place({ x: -50, y: 5000 }, open, screen)).toEqual({ x: 8, y: 192 })
  expect(place({ x: 100, y: 100 }, open, { w: 300, h: 200 })).toEqual({ x: 8, y: 8 })
})
it('unfolds upwards near the bottom, and folds back to the same place', () => {
  const at = { x: 100, y: 740 }
  expect(place(at, folded, screen)).toEqual(at)
  expect(place(at, open, screen)).toEqual({ x: 100, y: 192 })
})
