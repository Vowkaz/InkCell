import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { CHART_DARK, CHART_LIGHT } from '../shared/chart-colors.ts'
import { exportXlsx, importXlsx } from '../server/files.ts'
import { readEdit, readNew } from '../server/chart-write.ts'
import { all, parseXml, places } from '../server/chart-xml.ts'
import { Workbook } from '../server/workbook.ts'
import { AXES, bars, DATA, fileWith, num, partsOf, ser, space, str } from './chart-files.ts'

const book = () => { const wb = new Workbook(Workbook.empty()); wb.renameTab(wb.tabInfo()[0].name, 'Data'); wb.setCells('Data', 'A1', DATA as never); return wb }
const two = { categories: 'A2:A5', series: [{ name: 'Data!B1', values: 'B2:B5' }, { name: 'Data!C1', values: 'C2:C5' }] }
const make = (wb: Workbook, o: object) => wb.addChart('Data', readNew({ title: 'Sales', ...two, ...o }))
const change = (wb: Workbook, id: number, o: object) => wb.editChart('Data', id, readEdit(o))
const view = (wb: Workbook) => wb.chartViews('Data').at(-1)!
/** Every range stays next to the element it belongs to. */
const sound = (wb: Workbook, id: number) => { const c = wb.chart('Data', id); expect(places(parseXml(c.xml)).length).toBe(c.refs.length); expect(c.refs.every(Boolean)).toBe(true) }
const opened = async (chart: string) => new Workbook((await importXlsx(await fileWith({ charts: [chart] }))).snapshot)
const full = (extra = '', after = '') => ser(0, { tx: str('Data!$B$1', 'North'), cat: str('Data!$A$2:$A$5'), val: num('Data!$B$2:$B$5'), extra, after })

it('creates every type, and the file brings it back the same', async () => {
  for (const [type, kind] of [['columns', 'bar'], ['bars', 'bar'], ['lines', 'line'], ['area', 'area'], ['pie', 'pie']] as const) for (const stacked of type === 'pie' ? [undefined] : [undefined, true, 'percent']) {
    const wb = book()
    const id = make(wb, { type, ...(stacked && { stacked }), ...(type === 'pie' && { series: two.series.slice(0, 1) }), categoryTitle: type === 'pie' ? null : 'Month', labels: true })
    sound(wb, id)
    const v = view(wb)
    expect(v).toMatchObject({ drawn: true, title: 'Sales', legend: 'b', groups: [{ kind, ...(stacked && { stack: stacked === true ? 'stacked' : 'percent' }), ...(type === 'bars' && { horizontal: true }) }] })
    expect(v.series!.map(s => [s.name, s.values, s.labels])).toEqual((type === 'pie' ? [DATA.slice(1).map(r => r[1])] : [1, 2].map(c => DATA.slice(1).map(r => r[c]))).map((values, i) => [DATA[0][i + 1], values, 'value']))
    expect(v.categories!.map(c => c.v)).toEqual(['jan', 'feb', 'mar', 'apr'])
    if (type === 'pie') expect(v.series![0].colors).toEqual(CHART_LIGHT.slice(0, 4)); else { expect(v.series!.map(s => s.color)).toEqual(CHART_LIGHT.slice(0, 2)); expect(v.x!.title).toBe('Month') }
    const back = new Workbook((await importXlsx(await exportXlsx(wb.snapshot()))).snapshot)
    expect({ ...view(back), at: 0 }).toEqual({ ...v, at: 0 })
  }
})

it('writes elements in the order Excel asks for', () => {
  const wb = book(), id = make(wb, { type: 'lines', labels: true, stacked: true, valueTitle: 'R$', legend: 'top' })
  change(wb, id, { type: 'columns', colors: ['#111111', '#222222'], title: 'Other', labels: true })
  const doc = parseXml(wb.chart('Data', id).xml)
  const names = (e: string) => Array.from(all(doc, e)[0].childNodes).map(n => (n as { localName?: string }).localName)
  expect(names('chart')).toEqual(['title', 'autoTitleDeleted', 'plotArea', 'legend', 'plotVisOnly', 'dispBlanksAs'])
  expect(names('plotArea')).toEqual(['layout', 'barChart', 'catAx', 'valAx'])
  expect(names('barChart')).toEqual(['barDir', 'grouping', 'varyColors', 'ser', 'ser', 'gapWidth', 'overlap', 'axId', 'axId'])
  expect(names('ser')).toEqual(['idx', 'order', 'tx', 'spPr', 'dLbls', 'cat', 'val'])
  expect(names('valAx')).toEqual(['axId', 'scaling', 'delete', 'axPos', 'majorGridlines', 'title', 'numFmt', 'majorTickMark', 'minorTickMark', 'tickLblPos', 'spPr', 'crossAx', 'crosses', 'crossBetween'])
  expect(names('legend')).toEqual(['legendPos', 'overlay'])
  sound(wb, id)
})

it('draws lines straight, new or turned from another type', () => {
  const wb = book(), id = make(wb, { type: 'lines' })
  expect(wb.chart('Data', id).xml.match(/smooth val="0"/g)).toHaveLength(2)
  change(wb, id, { type: 'area' }); expect(wb.chart('Data', id).xml).not.toContain('smooth')
  change(wb, id, { type: 'lines' }); expect(wb.chart('Data', id).xml.match(/smooth val="0"/g)).toHaveLength(2)
})

it('tells a name from a cell', () => {
  const wb = book()
  make(wb, { type: 'lines', series: [{ name: 'Q1', values: 'B2:B5' }, { name: 'Data!C1', values: 'C2:C5' }, { name: 'Wow!', values: 'C2:C5' }, { name: 'a\u0001<b>', values: 'C2:C5' }] })
  expect(view(wb).series!.map(s => s.name)).toEqual(['Q1', 'South', 'Wow!', 'a<b>'])
})

it('changes only what is asked in a chart of a file', async () => {
  const trend = '<c:trendline><c:trendlineType val="linear"/><c:dispRSqr val="0"/><c:dispEq val="0"/></c:trendline>'
  const wb = await opened(bars(full(trend), { title: '<c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:rPr sz="2000"/><a:t>Old</a:t></a:r><a:r><a:t> one</a:t></a:r></a:p></c:rich></c:tx></c:title>' }))
  const before = wb.chart('Data', 1).xml
  expect(change(wb, 1, { title: 'New' })).toEqual([])
  expect(wb.chart('Data', 1).xml).toBe(before.replace('<a:t>Old</a:t></a:r><a:r><a:t> one</a:t></a:r>', '<a:t>New</a:t></a:r>'))
  expect(change(wb, 1, { type: 'bars' })).toEqual([])
  expect(wb.chart('Data', 1).xml).toContain(trend)
  expect(view(wb)).toMatchObject({ groups: [{ horizontal: true }], x: { reversed: true } })
  change(wb, 1, { type: 'columns', title: null })
  expect(view(wb).groups![0].horizontal).toBeUndefined(); expect(view(wb).x!.reversed).toBeUndefined(); expect(view(wb).title).toBeUndefined()
  sound(wb, 1)
})

it('keeps the looks of the series that stay', async () => {
  const red = '<c:spPr><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></c:spPr>'
  const wb = await opened(bars(full(red) + ser(1, { tx: str('Data!$C$1'), cat: str('Data!$A$2:$A$5'), val: num('Data!$C$2:$C$5') })))
  change(wb, 1, { series: [{ values: 'C2:C5' }, { values: 'B2:B5' }] })
  expect(view(wb).series!.map(s => [s.name, s.color])).toEqual([['South', expect.not.stringMatching('#ff0000')], ['North', '#ff0000']])
  change(wb, 1, { series: [{ name: 'Only', values: 'B2:B4' }] })
  expect(view(wb).series!.map(s => [s.name, s.values])).toEqual([['Only', [10, 30, 25]]])
  change(wb, 1, { series: [{ values: 'B2:B4' }, { name: 'Data!C1', values: 'C2:C4' }] })
  expect(view(wb).series!.map(s => [s.name, s.values])).toEqual([['Only', [10, 30, 25]], ['South', [20, 15, 40]]])
  sound(wb, 1)
})

it('says what a new type leaves out', async () => {
  const wb = await opened(space(`<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>${full('<c:trendline><c:trendlineType val="linear"/></c:trendline>')}<c:axId val="1"/><c:axId val="2"/></c:barChart><c:lineChart><c:grouping val="standard"/>${ser(1, { tx: str('Data!$C$1'), cat: str('Data!$A$2:$A$5'), val: num('Data!$C$2:$C$5'), extra: '<c:spPr><a:ln><a:solidFill><a:srgbClr val="00FF00"/></a:solidFill></a:ln></c:spPr>' })}<c:axId val="1"/><c:axId val="2"/></c:lineChart>${AXES}`))
  expect(change(wb, 1, { type: 'area' })).toEqual(['the mix of types', 'trend lines'])
  expect(view(wb)).toMatchObject({ drawn: true, groups: [{ kind: 'area' }] }); expect(view(wb).series!.map(s => s.name)).toEqual(['North', 'South']); expect(view(wb).series![1].color).toBe('#00ff00')
  sound(wb, 1)
  expect(() => change(wb, 1, { type: 'pie' })).toThrow('one series')
  change(wb, 1, { type: 'pie', series: [{ values: 'C2:C5' }] })
  expect(view(wb)).toMatchObject({ groups: [{ kind: 'pie' }], series: [{ name: 'South' }] })
  expect(wb.chart('Data', 1).xml).not.toContain('Ax>')
  sound(wb, 1)
})

it('turns a chart the app does not draw into one it does', async () => {
  const wb = await opened(space(`<c:radarChart><c:radarStyle val="marker"/>${full()}<c:axId val="1"/><c:axId val="2"/></c:radarChart>${AXES}`))
  expect(view(wb).drawn).toBe(false)
  expect(() => change(wb, 1, { colors: ['#111111'] })).toThrow('colors cannot change')
  change(wb, 1, { type: 'lines' })
  expect(view(wb)).toMatchObject({ drawn: true, series: [{ name: 'North', values: [10, 30, 25, 50] }] })
})

it('goes from lines to a pie and back in the colours of the app', () => {
  const wb = book(), id = make(wb, { type: 'lines', series: [two.series[0]] })
  change(wb, id, { type: 'pie' }); expect(view(wb).series![0].colors).toEqual(CHART_LIGHT.slice(0, 4))
  change(wb, id, { colors: [null, '#000000'] }); expect(view(wb).series![0].colors![1]).toBe('#000000')
  expect(change(wb, id, { type: 'columns' })).toEqual(['colours of single points'])
  change(wb, id, { series: two.series, stacked: 'percent' }); change(wb, id, { stacked: false })
  expect(view(wb).groups![0].stack).toBeUndefined()
})

it('finds a free place right of the data, also with the smaller rows of Excel', () => {
  const wb = book()
  make(wb, { type: 'columns' }); make(wb, { type: 'lines' }); wb.addChart('Data', readNew({ type: 'area', title: 'x', ...two, at: 'J30', width: 300, height: 200 }))
  const [a, b, c] = wb.chartsIn('Data').map(x => x.at)
  expect(a).toEqual({ r: 1, c: 4, dx: 0, dy: 0, w: 560, h: 320 })
  expect(b.c).toBe(4); expect(b.r * 20).toBeGreaterThan(a.r * 20 + a.h)
  expect(c).toEqual({ r: 29, c: 9, dx: 0, dy: 0, w: 300, h: 200 })
  change(wb, 3, { at: 'A1', width: 400 }); expect(wb.chart('Data', 3).at).toEqual({ r: 0, c: 0, dx: 0, dy: 0, w: 400, h: 200 })
})

it('refuses what a chart cannot be', () => {
  const wb = book()
  for (const [o, why] of [[{ type: 'radar' }, /type/], [{ type: 'pie' }, /one series/], [{ type: 'columns', color: 1 }, /color/], [{ type: 'columns', series: [] }, /series/], [{ type: 'columns', series: [{ values: 'B2:C5' }] }, /several rows and columns/],
    [{ type: 'columns', series: [{ values: 'Nope!B2:B5' }] }, /not a range/], [{ type: 'lines', colors: ['red'] }, /must look like/], [{ type: 'lines', labels: 'percent' }, /percent/], [{ type: 'lines', at: 'F' }, /must be a cell/], [{ type: 'pie', series: [two.series[0]], stacked: true }, /stacked/]] as const) expect(() => make(wb, o), JSON.stringify(o)).toThrow(why)
  expect(wb.chartsIn('Data')).toEqual([])
  expect(() => readEdit({})).toThrow('something to change')
})

it('exports a chart made here with its values and its name', async () => {
  const wb = book(); make(wb, { type: 'columns' })
  const files = await partsOf(await exportXlsx(wb.snapshot()), /charts\/chart1\.xml|drawing1\.xml$/)
  const xml = Object.entries(files).find(([k]) => /chart1\.xml$/.test(k))![1]
  expect(xml).toContain('<c:f>Data!$B$2:$B$5</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="4"/>')
  expect(xml).not.toContain('smooth')
  expect(xml).toContain('<c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>North</c:v></c:pt></c:strCache>')
})

it('uses the colours of the design system', () => {
  const { color } = JSON.parse(readFileSync('design-system/project/tokens.json', 'utf8'))
  const tokens = color.tokens.filter((t: { name: string }) => /^chart-\d$/.test(t.name))
  expect(tokens.map((t: { value: { light: string } }) => t.value.light)).toEqual(CHART_LIGHT); expect(tokens.map((t: { value: { dark: string } }) => t.value.dark)).toEqual(CHART_DARK)
})
