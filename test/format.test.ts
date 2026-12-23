import { expect, it } from 'vitest'
import { display, typedNumber } from '../shared/format.ts'
import { countCells } from '../web/src/changes.ts'

it('shows plain numbers in the reader\'s language', () => {
  expect(display({ v: 1695.63 }, 'pt-BR')).toBe('1695,63')
  expect(display({ v: 0.1 + 0.2 })).toBe('0.3')
  expect(display({ v: 1234.5, s: { numFmt: '#,##0.00' } }, 'pt-BR')).toBe('1.234,50')
})
it('reads typed decimal commas only where they are used', () => {
  expect(typedNumber('1.234,56', 'pt-BR')).toBe('1234.56'); expect(typedNumber('1,5', 'pt-BR')).toBe('1.5')
  expect(typedNumber('1,5', 'en-US')).toBe('1,5'); expect(typedNumber('a,5', 'pt-BR')).toBe('a,5')
})
it('counts overlapping changes once', () => {
  const x = (r1: number, c1: number, r2: number, c2: number, tab = 'a') => ({ tab, r1, c1, r2, c2 })
  expect(countCells([x(0, 0, 9, 0), x(5, 0, 14, 1), x(0, 0, 0, 0), x(0, 0, 0, 0, 'b')])).toBe(26)
})
