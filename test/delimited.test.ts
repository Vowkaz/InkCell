import { expect, it } from 'vitest'
import { splitDelimited } from '../shared/delimited.ts'

it('splits cells copied from another spreadsheet', () => {
  expect(splitDelimited('a\tb\r\n\t2\r\n', '\t')).toEqual([['a', 'b'], ['', '2']])
  expect(splitDelimited('"two\nlines"\t"say ""hi"""', '\t')).toEqual([['two\nlines', 'say "hi"']])
  expect(splitDelimited('1,5; x', '\t')).toEqual([['1,5; x']])
})
