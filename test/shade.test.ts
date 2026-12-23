import { describe, expect, it } from 'vitest'
import { contrast, darkFill, darkText } from '../web/src/shade.ts'

const SHEET = '#15161f', INK = '#eeeef6'
const FILLS = ['#ddebf7', '#e2efda', '#fff2cc', '#fce4d6', '#f2f2f2', '#ffffff', '#ffff00', '#ff0000', '#00ff00', '#ed7d31', '#4472c4', '#808080', '#1f4e78', '#c00000', '#000000']
const parts = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))

describe('cell colours on the dark sheet', () => {
  it('keeps the normal text readable on any fill', () => {
    for (const x of FILLS) expect(contrast(darkFill(x), INK), x).toBeGreaterThanOrEqual(4.5)
  })
  it('keeps chosen text colours readable, with and without a fill', () => {
    for (const x of FILLS) {
      expect(contrast(darkText(x), SHEET), x).toBeGreaterThanOrEqual(4.5)
      for (const y of FILLS) expect(contrast(darkText(x, darkFill(y)), darkFill(y)), `${x} on ${y}`).toBeGreaterThanOrEqual(4.5)
    }
  })
  it('turns pale fills dark in the same hue', () => {
    const [r, , b] = parts(darkFill('#ddebf7')), green = parts(darkFill('#e2efda'))
    expect(b).toBeGreaterThan(r)
    expect(green[1]).toBe(Math.max(...green))
    expect(Math.max(r, b)).toBeLessThan(90)
  })
  it('keeps a header fill, and lifts a black one off the sheet', () => {
    parts(darkFill('#1f4e78')).forEach((v, i) => expect(Math.abs(v - parts('#1f4e78')[i])).toBeLessThanOrEqual(2))
    expect(contrast(darkFill('#000000'), SHEET)).toBeGreaterThan(1.5)
  })
})
