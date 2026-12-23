import { expect, it } from 'vitest'
import { place, stretch } from '../web/src/float.ts'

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
it('stretches from any side and leaves the opposite one in place', () => {
  const from = { x: 700, y: 100, w: 400, h: 600 }
  expect(stretch(from, 'nw', { x: -100, y: -50 }, screen)).toEqual({ x: 600, y: 50, w: 500, h: 650 })
  expect(stretch(from, 'se', { x: 50, y: -100 }, screen)).toEqual({ x: 700, y: 100, w: 450, h: 500 })
  expect(stretch(from, 'e', { x: 20, y: 99 }, screen)).toEqual({ x: 700, y: 100, w: 420, h: 600 })
})
it('neither shrinks out of use nor grows off the screen', () => {
  const from = { x: 700, y: 100, w: 400, h: 600 }
  expect(stretch(from, 'nw', { x: 900, y: 900 }, screen)).toEqual({ x: 740, y: 300, w: 360, h: 400 })
  expect(stretch(from, 'nw', { x: -9000, y: -9000 }, screen)).toEqual({ x: 8, y: 8, w: 1092, h: 692 })
  expect(stretch(from, 'se', { x: 9000, y: 9000 }, screen)).toEqual({ x: 700, y: 100, w: 492, h: 692 })
})
