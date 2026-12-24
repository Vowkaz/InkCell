import { expect, it } from 'vitest'
import type { ChartSeries, ChartView } from '../shared/types.ts'
import { draw, fit, type Mark, scaleOf } from '../web/src/chart.ts'

const measure = (t: string) => t.length * 7
const s = (values: (number | null)[], more: Partial<ChartSeries> = {}): ChartSeries => ({ name: 'S', color: '#112233', values, ...more })
const view = (kind: NonNullable<ChartView['groups']>[number]['kind'], series: ChartSeries[], more: Partial<ChartView> = {}, group = {}): ChartView => ({
  id: 1, at: { r: 0, c: 0, dx: 0, dy: 0, w: 400, h: 300 }, name: 'x', ranges: [], type: kind, drawn: true, blanks: 'gap', x: {}, y: { grid: true }, series,
  categories: series[0].values.map((_, i) => ({ v: `c${i}` })), groups: [{ kind, series: series.map((_, i) => i), ...group }], ...more })
const go = (v: ChartView) => draw(v, 400, 300, measure, 'en-US')
type Bar = Extract<Mark, { kind: 'bar' }>
const barsOf = (v: ChartView) => go(v).marks.filter((m): m is Bar => m.kind === 'bar')
const sane = (v: ChartView) => { const text = JSON.stringify(go(v)); expect(text).not.toMatch(/null,|NaN|Infinity/) }

it('picks clean steps', () => {
  expect(scaleOf([3, 47])).toEqual({ min: 0, max: 50, ticks: [0, 10, 20, 30, 40, 50] })
  expect(scaleOf([-30, 80])).toMatchObject({ min: -50, max: 100 })
  expect(scaleOf([0.1, 0.35]).ticks).toEqual([0, 0.1, 0.2, 0.3, 0.4])
  // A line far from zero does not have to start there. A bar does.
  expect(scaleOf([980, 1000], {}, false).min).toBe(980); expect(scaleOf([980, 1000]).min).toBe(0)
  expect(scaleOf([5, 20], { min: 10, max: 18 })).toMatchObject({ min: 10, max: 18, ticks: expect.arrayContaining([10, 18]) })
  for (const odd of [[], [0, 0], [7, 7], [-7, -7], [1e-9, 2e-9], [1e15, 2e15]]) { const x = scaleOf(odd); expect(x.max).toBeGreaterThan(x.min); expect(x.ticks.length).toBeGreaterThan(1) }
  expect(scaleOf([1], { min: 5, max: 5 })).toEqual(scaleOf([1]))
})

it('draws bars as long as their values, on both sides of zero', () => {
  const [a, b, c] = barsOf(view('bar', [s([10, 20, -10])]))
  expect(b.h / a.h).toBeCloseTo(2); expect(c.h).toBeCloseTo(a.h); expect(c.y).toBeCloseTo(a.y + a.h)
  const [x, y] = barsOf(view('bar', [s([10, 20])], {}, { horizontal: true }))
  expect(y.w / x.w).toBeCloseTo(2); expect(x.y).toBeGreaterThan(y.y)
  expect(barsOf(view('bar', [s([10, 20])], { x: { reversed: true } }, { horizontal: true }))[0].y).toBeLessThan(x.y)
})

it('stacks bars, also as shares of a whole', () => {
  const [a, , b] = barsOf(view('bar', [s([10, 10]), s([30, 10])], {}, { stack: 'stacked' }))
  expect(b.y + b.h).toBeCloseTo(a.y - 1); expect((b.h + 1) / (a.h + 1)).toBeCloseTo(3)
  const shares = barsOf(view('bar', [s([10, 1]), s([30, 1])], {}, { stack: 'percent' }))
  expect(shares[0].h + shares[2].h).toBeCloseTo(shares[1].h + shares[3].h)
  expect(go(view('bar', [s([10]), s([30])], {}, { stack: 'percent' })).texts.map(t => t.text)).toContain('100%')
  // An invisible base still lifts what stands on it.
  const floating = barsOf(view('bar', [s([10], { color: 'none' }), s([30])], {}, { stack: 'stacked' }))
  expect(floating).toHaveLength(1); expect(floating[0].y + floating[0].h).toBeLessThan(270)
})

it('breaks, joins or drops a line where there is nothing', () => {
  const paths = (blanks: ChartView['blanks']) => go(view('line', [s([1, 2, null, 4, 5])], { blanks })).marks.filter(m => m.kind === 'line')
  expect(paths('gap')).toHaveLength(2); expect(paths('span')).toHaveLength(1)
  expect(paths('zero')).toMatchObject([{ d: expect.stringMatching(/^M(.*L){4}/) }])
  expect(go(view('line', [s([null, 3, null])])).marks).toMatchObject([{ kind: 'line' }, { kind: 'dot' }])
})

it('takes odd data without breaking', () => {
  for (const kind of ['bar', 'line', 'area', 'pie', 'doughnut', 'scatter'] as const) for (const values of [[], [5], [5, 5, 5], [0, 0], [-1, -2], [null, null], [1e12, 1e-12]]) sane(view(kind, [s(values, kind === 'scatter' ? { x: values } : {})]))
  sane({ ...view('bar', [s([1])]), series: [], groups: [], categories: [] })
  for (const [w, h] of [[120, 80], [20, 20], [0, 0]]) expect(() => draw(view('bar', [s([1, 2])], { title: 'A long title', legend: 'r' }), w, h, measure, 'en-US')).not.toThrow()
  expect(go(view('line', [s([null])])).empty).toBe(true)
})

it('cuts a pie by share, without the sign and without zeros', () => {
  const { marks, hit } = go(view('pie', [s([1, 0, -3], { colors: ['#111111', '#222222', '#333333'] })]))
  expect(marks.map(m => m.color)).toEqual(['#111111', '#333333'])
  expect(hit(210, 100)?.rows).toEqual([{ color: '#111111', name: '25%', value: '1' }])
  expect(go(view('pie', [s([4])])).marks[0]).toMatchObject({ d: expect.stringMatching(/A.*A.*Z/) })
  expect(go(view('pie', [s([0, 0])])).empty).toBe(true)
})

it('uses the axis on the right for the series that asks for it', () => {
  const v = { ...view('bar', [s([10, 20]), s([.1, .2], { numFmt: '0%' })]), groups: [{ kind: 'bar' as const, series: [0] }, { kind: 'line' as const, series: [1], second: true as const }], y2: { numFmt: '0%' } }
  const { texts } = go(v)
  expect(texts.filter(t => t.role === 'tick' && t.at === 'start').map(t => t.text)).toContain('20%')
  expect(texts.filter(t => t.role === 'tick' && t.at === 'end').map(t => t.text)).toContain('20')
})

it('names every series, and skips names that would touch', () => {
  const many = view('line', [s(Array.from({ length: 60 }, (_, i) => i)), s([1], { name: 'Hidden', color: 'none' })], { legend: 'b' })
  const { keys, texts } = go(many)
  expect(keys.map(k => k.text)).toEqual(['S'])
  const ticks = texts.filter(t => t.role === 'tick' && /^c\d/.test(t.text)).map(t => t.x)
  expect(ticks.length).toBeGreaterThan(5); expect(ticks.length).toBeLessThan(20)
  expect(go(view('bar', Array.from({ length: 40 }, (_, i) => s([1], { name: `n${i}` })), { legend: 'r' })).keys.at(-1)!.text).toMatch(/^\+\d+$/)
  expect(fit('Something long', 50, measure)).toBe('Someth…')
})

it('says what is under the pointer', () => {
  const { hit, plot } = go(view('line', [s([1, 2]), s([3, 4], { name: 'T' })]))
  expect(hit(plot.x + plot.w * .8, plot.y + 50)).toMatchObject({ title: 'c1', rows: [{ name: 'S', value: '2' }, { name: 'T', value: '4' }], guide: { role: 'axis' } })
  expect(hit(0, 0)).toBeNull()
})
