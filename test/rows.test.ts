import { expect, it } from 'vitest'
import { rowMap, rowTops } from '../web/src/rows.ts'

it('changes nothing without hidden rows', () => {
  const m = rowMap([])
  expect([m.count, m.at(7), m.of(7), m.shows(7)]).toEqual([0, 7, 7, true])
})
it('skips hidden rows both ways', () => {
  const m = rowMap([[1, 2], [4, 4], [8, 9]])
  const shown = [0, 3, 5, 6, 7, 10, 11]
  expect(m.count).toBe(5)
  expect(shown.map((_, i) => m.at(i))).toEqual(shown)
  expect(shown.map(m.of)).toEqual([0, 1, 2, 3, 4, 5, 6])
  expect([1, 2, 4, 9].map(r => m.at(m.of(r)))).toEqual([3, 3, 5, 10])
  expect([0, 1, 2, 3, 4, 8, 10].map(m.shows)).toEqual([true, false, false, true, false, false, true])
})
it('places rows of different heights, skipping hidden ones', () => {
  const tops = rowTops(rowMap([[2, 3]]), { 1: 50, 2: 99, 5: 10 }, 20)
  expect([0, 1, 2, 3, 4].map(tops.top)).toEqual([0, 20, 70, 90, 100])
  expect([0, 19, 20, 69, 70, 89, 90, 99, 100, 125].map(tops.at)).toEqual([0, 0, 1, 1, 2, 2, 3, 3, 4, 5])
  const plain = rowTops(rowMap([]), {}, 20)
  expect([plain.top(7), plain.at(145)]).toEqual([140, 7])
})
