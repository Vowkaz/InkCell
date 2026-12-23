import { expect, it } from 'vitest'
import { readFindings, readQuestions } from '../server/search.ts'

const block = (body: string) => `\`\`\`search\n${body}\n\`\`\``

it('reads the questions, and keeps each one short', () => {
  expect(readQuestions(block('a\n\n b '))).toEqual(['a', 'b'])
  expect(readQuestions('```js\nreply("x")\n```')).toBeNull()
  expect(readQuestions(block('1\n2\n3\n4\n5\n6\n7'))).toHaveLength(7)
  expect(readQuestions(block('x'.repeat(400)))![0]).toHaveLength(300)
})

it('reads the findings in the order of the questions, with web links only', () => {
  const found = [
    { question: 2, answer: '13.65', note: 'Two sources disagree.', sources: [{ title: 'Bad', url: 'javascript:alert(1)' }, { title: 'BCB', url: 'https://bcb.gov.br/x' }] },
    { question: 1, answer: '13.75', note: null, sources: [] },
  ]
  const expected = [
    { question: 'Selic?', answer: '13.75', sources: [] },
    { question: 'CDI?', answer: '13.65', note: 'Two sources disagree.', sources: [{ title: 'BCB', url: 'https://bcb.gov.br/x' }] },
    { question: 'IPCA?', answer: '', note: 'Nothing was found.', sources: [] },
  ]
  const questions = ['Selic?', 'CDI?', 'IPCA?']
  expect(readFindings(JSON.stringify(found), questions)).toEqual(expected)
  expect(readFindings(`Here it is.\n\`\`\`json\n${JSON.stringify(found, null, 1)}\n\`\`\``, questions)).toEqual(expected)
  expect(readFindings('oops', questions)).toBeNull()
  expect(readFindings('[1]', questions)).toBeNull()
})

it('reads findings with links written around them', () => {
  const found = JSON.stringify([{ question: 1, answer: '13.75 [a year]', note: null, sources: [] }])
  for (const text of [`${found}\n\nSources:\n- [BCB](https://bcb.gov.br)`, `Per [BCB](https://bcb.gov.br):\n${found}`]) {
    expect(readFindings(text, ['Selic?'])).toEqual([{ question: 'Selic?', answer: '13.75 [a year]', sources: [] }])
  }
})

it('keeps the good findings when another one is empty or malformed, and warns about it', () => {
  const found = [{ question: 1, answer: 13.75 }, { question: 2, answer: null, note: 'Not published yet.' }, { question: 3, answer: '', note: null, sources: [] }, { question: 4, answer: { a: 1 } }]
  expect(readFindings(JSON.stringify(found), ['a', 'b', 'c', 'd'])).toEqual([
    { question: 'a', answer: '13.75', sources: [] },
    { question: 'b', answer: '', note: 'Not published yet.', sources: [] },
    { question: 'c', answer: '', note: 'Nothing was found.', sources: [] },
    { question: 'd', answer: '', note: 'Nothing was found.', sources: [] },
  ])
})
