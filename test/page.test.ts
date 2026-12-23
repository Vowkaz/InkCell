import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { names, texts as app } from '../web/src/texts.ts'

const file = '../docs/texts.js'
await import(file)
const texts = (globalThis as unknown as { pageTexts: Record<string, Record<string, unknown>> }).pageTexts
const html = readFileSync('docs/index.html', 'utf8')
const keys = [...html.matchAll(/ data-(?:t|label)="(\w+)"/g)].map(x => x[1]!)

test('the project page has every text in every language of the app', () => {
  expect(Object.keys(texts).sort()).toEqual(Object.keys(names).filter(x => x !== 'pt').sort())
  for (const [lang, t] of Object.entries(texts)) {
    expect(t.name).toBe(names[lang as keyof typeof names])
    expect(t.theme).toEqual(app[lang as keyof typeof app].theme)
    expect(Object.keys(t).sort()).toEqual([...keys, 'name', 'locale', 'language', 'point', 'theme', 'themeHint', 'title', 'description'].sort())
    expect(Object.values(t).every(Boolean)).toBe(true)
  }
})
