import { expect, it } from 'vitest'
import { MAX_POINTS, readPalette, sample } from '../server/chart-look.ts'
import { importXlsx } from '../server/files.ts'
import type { Raw } from '../shared/types.ts'
import { Workbook } from '../server/workbook.ts'
import { AXES, bars, DATA, fileWith, num, ser, SIMPLE, space, str } from './chart-files.ts'

const open = async (xml: string, rows: Raw[][] = DATA) => new Workbook((await importXlsx(await fileWith({ charts: [xml], rows }))).snapshot)
const look = async (xml: string, rows?: Raw[][]) => (await open(xml, rows)).chartViews('Data')[0]
const cat = str('Data!$A$2:$A$5', 'jan'), north = num('Data!$B$2:$B$5', 1), south = num('Data!$C$2:$C$5', 1)
const pair = ser(0, { tx: str('Data!$B$1', 'x'), cat, val: north }) + ser(1, { tx: str('Data!$C$1', 'x'), cat, val: south })
const group = (name: string, inner: string, axes = '<c:axId val="1"/><c:axId val="2"/>') => `<c:${name}>${inner}${axes}</c:${name}>`
const fill = (c: string) => `<c:spPr><a:solidFill>${c}</a:solidFill></c:spPr>`

it('reads columns with their data as it is now', async () => {
  const w = await open(SIMPLE)
  w.setCells('Data', 'B2', [[11]]); w.setCells('Data', 'B1', [['N']])
  expect(w.chartViews('Data')[0]).toEqual({
    id: 1, at: { r: 1, c: 4, dx: 10, dy: 0, w: 374, h: 310 }, name: 'Sales', title: 'Sales', type: 'bar', drawn: true, legend: 'r', blanks: 'gap',
    ranges: ['Data!$B$1', 'Data!$A$2:$A$5', 'Data!$B$2:$B$5', 'Data!$C$1', 'Data!$C$2:$C$5'],
    categories: ['jan', 'feb', 'mar', 'apr'].map(v => ({ v })), x: {}, y: {},
    groups: [{ kind: 'bar', series: [0, 1], gap: 150, overlap: 0 }],
    series: [{ name: 'N', color: '#4472c4', values: [11, 30, 25, 50] }, { name: 'South', color: '#ed7d31', values: [20, 15, 40, 35] }].map((s, i) => ({ ...s, color: i ? expect.any(String) : expect.stringMatching(/^#[0-9a-f]{6}$/) })),
  })
})

it('reads each kind that it draws', async () => {
  const kinds: [string, object][] = [
    [group('barChart', `<c:barDir val="bar"/><c:grouping val="percentStacked"/>${pair}<c:overlap val="100"/>`), { kind: 'bar', horizontal: true, stack: 'percent', overlap: 100 }],
    [group('lineChart', `<c:grouping val="standard"/>${pair}<c:marker val="1"/>`), { kind: 'line' }],
    [group('areaChart', `<c:grouping val="stacked"/>${pair}`), { kind: 'area', stack: 'stacked' }],
    [group('pieChart', `<c:varyColors val="1"/>${pair}`, ''), { kind: 'pie', series: [0] }],
    [group('doughnutChart', `<c:varyColors val="1"/>${pair}<c:holeSize val="60"/>`, ''), { kind: 'doughnut', series: [0, 1], hole: 60 }],
    [group('scatterChart', `<c:scatterStyle val="lineMarker"/><c:ser><c:idx val="0"/><c:xVal>${north}</c:xVal><c:yVal>${south}</c:yVal></c:ser>`), { kind: 'scatter' }],
  ]
  for (const [xml, wants] of kinds) {
    const view = await look(space(xml + (xml.includes('axId') ? AXES : '')))
    expect(view.drawn, xml.slice(0, 14)).toBe(true)
    expect(view.groups![0]).toMatchObject(wants)
  }
  expect((await look(space(kinds[3][0]))).series![0].colors).toHaveLength(4)
  expect((await look(space(kinds[5][0] + AXES))).series![0]).toMatchObject({ x: [10, 30, 25, 50], values: [20, 15, 40, 35] })
})

it('reads columns with a line on a second axis', async () => {
  const xml = space(group('barChart', `<c:barDir val="col"/><c:grouping val="clustered"/>${ser(0, { cat, val: north })}`) + group('lineChart', `<c:grouping val="standard"/>${ser(1, { cat, val: south })}`, '<c:axId val="3"/><c:axId val="4"/>') + AXES
    + '<c:valAx><c:axId val="4"/><c:scaling><c:max val="90"/></c:scaling><c:delete val="0"/><c:axPos val="r"/><c:title><c:tx><c:rich><a:p><a:r><a:t>Rate</a:t></a:r></a:p></c:rich></c:tx></c:title><c:numFmt formatCode="0%" sourceLinked="0"/><c:crossAx val="3"/></c:valAx><c:catAx><c:axId val="3"/><c:delete val="1"/><c:axPos val="b"/><c:crossAx val="4"/></c:catAx>')
  expect(await look(xml)).toMatchObject({ drawn: true, type: 'bar+line', groups: [{ kind: 'bar' }, { kind: 'line', second: true }], y2: { title: 'Rate', max: 90, numFmt: '0%' } })
})

it('says which kinds it cannot draw', async () => {
  const log = AXES.replace('<c:axId val="2"/><c:scaling>', '<c:axId val="2"/><c:scaling><c:logBase val="10"/>')
  for (const [xml, type] of [[space(group('bar3DChart', pair) + AXES), 'bar3D'], [space(group('radarChart', pair) + AXES), 'radar'], [bars(pair).replace(AXES, log), 'bar'], [space(group('areaChart', pair) + group('lineChart', pair) + AXES), 'area+line']]) {
    const view = await look(xml)
    expect(view).toMatchObject({ drawn: false, type, ranges: expect.arrayContaining(['Data!$B$2:$B$5']) })
    expect(view).not.toHaveProperty('series')
  }
})

it('reads colours, also those of the theme and those made invisible', async () => {
  const xml = bars(ser(0, { val: north, extra: fill('<a:schemeClr val="accent2"><a:lumMod val="50000"/></a:schemeClr>') }) + ser(1, { val: south, extra: '<c:spPr><a:noFill/></c:spPr>' }) + ser(2, { val: south, extra: `${fill('<a:srgbClr val="ABCDEF"/>')}<c:dPt><c:idx val="1"/>${fill('<a:srgbClr val="ff0000"/>')}</c:dPt>` }) + ser(3, { val: south, extra: fill('<a:srgbClr val="javascript:x"/>') }))
  const w = await open(xml)
  const snap = w.snapshot(); snap.theme = '<a:theme xmlns:a="x"><a:clrScheme><a:accent2><a:srgbClr val="8040FF"/></a:accent2></a:clrScheme></a:theme>'
  const [a, b, c, d] = new Workbook(snap).chartViews('Data')[0].series!
  expect([a.color, b.color, c.color]).toEqual(['#402080', 'none', '#abcdef'])
  expect(c.colors).toEqual([null, '#ff0000', null, null])
  expect(d.color).toMatch(/^#[0-9a-f]{6}$/)
  expect(readPalette('<broken').accent1).toBe('4472C4')
})

it('leaves out what a filter hides, unless the chart shows it', async () => {
  for (const [visible, values] of [['1', [10, 25]], ['0', [10, 30, 25, 50]]] as const) {
    const w = await open(SIMPLE.replace('plotVisOnly val="1"', `plotVisOnly val="${visible}"`))
    w.setTable('Data', w.range('Data', 'A1:C5')); w.setFilter('Data', 0, { keep: true, values: ['jan', 'mar'] })
    expect(w.chartViews('Data')[0].series![0].values).toEqual(values)
  }
})

it('shows dates as dates, and errors, text and blanks as blanks', async () => {
  const w = await open(SIMPLE)
  w.setCells('Data', 'A2', [['2026-01-31'], ['2026-02-28']]); w.setCells('Data', 'B2', [['=1/0'], ['x'], [null], [7]]); w.format('Data', 'B5', { numFmt: '0.00' })
  const v = w.chartViews('Data')[0]
  expect(v.categories!.slice(0, 2)).toEqual([{ v: 46053, s: { numFmt: 'yyyy-mm-dd' } }, { v: 46081, s: { numFmt: 'yyyy-mm-dd' } }])
  expect(v.series![0]).toMatchObject({ values: [null, null, null, 7], numFmt: '0.00' })
  expect(v.y).toEqual({ numFmt: '0.00' })
})

it('joins categories with two levels, and numbers those without any', async () => {
  const rows = [['Year', 'Month', 'v'], [2025, 'nov', 1], [null, 'dec', 2], [2026, 'jan', 3], [null, 'feb', 4]]
  const two = `<c:multiLvlStrRef><c:f>Data!$A$2:$B$5</c:f></c:multiLvlStrRef>`
  expect((await look(bars(ser(0, { cat: two, val: south })), rows)).categories!.map(c => c.v)).toEqual(['2025 nov', '2025 dec', '2026 jan', '2026 feb'])
  expect((await look(bars(ser(0, { val: south })), rows)).categories!.map(c => c.v)).toEqual(['1', '2', '3', '4'])
})

it('says when Excel shows more', async () => {
  expect(await look(SIMPLE)).not.toHaveProperty('simplified')
  expect((await look(bars(ser(0, { val: north, extra: '<c:trendline><c:trendlineType val="linear"/></c:trendline>' })))).simplified).toBe(true)
})

it('keeps peaks when there are too many points', async () => {
  const values = Array.from({ length: 50_000 }, (_, i) => (i === 12_345 ? 999 : i === 40_001 ? -999 : Math.sin(i)))
  const keep = sample([{ values }], values.length)!
  expect(keep.length).toBeLessThanOrEqual(MAX_POINTS)
  expect(keep).toEqual(expect.arrayContaining([12_345, 40_001]))
  expect(sample([{ values }], MAX_POINTS)).toBeNull()
  const w = await open(bars(ser(0, { cat: str('Data!$A$2:$A$3001', ''), val: num('Data!$B$2:$B$3001', 1) })), [['a', 'b'], ...Array.from({ length: 3000 }, (_, i) => [`k${i}`, i])])
  const v = w.chartViews('Data')[0]
  expect(v.sampled).toBe(3000); expect(v.categories).toHaveLength(v.series![0].values.length)
  expect(v.categories![5].v).toBe(`k${v.series![0].values[5]}`)
})
