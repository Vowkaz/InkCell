import JSZip from 'jszip'
import { expect, it } from 'vitest'
import { readEdit, readNew } from '../server/chart-write.ts'
import { all, parseXml, places, readRef, writeRef } from '../server/chart-xml.ts'
import { exportXlsx, importXlsx } from '../server/files.ts'
import { runScript } from '../server/sandbox.ts'
import { Workbook } from '../server/workbook.ts'
import { readCharts } from '../server/xlsx-charts.ts'
import { AXES, bars, fileWith, type Made, num, partsOf, ser, space, str } from './chart-files.ts'

/* Files and requests that once broke a chart, an export or the server. */
const one = (extra = '') => ser(0, { tx: str('Data!$B$1', 'North'), cat: str('Data!$A$2:$A$5'), val: num('Data!$B$2:$B$5'), extra })
const open = async (xml: string, o: Made = {}) => { const i = await importXlsx(await fileWith({ charts: [xml], ...o })); return { ...i, wb: new Workbook(i.snapshot) } }
const chartOut = async (wb: Workbook) => Object.values(await partsOf(await exportXlsx(wb.snapshot()), /charts\/chart/))[0]
const fresh = (rows: unknown[][]) => { const wb = new Workbook(Workbook.empty()); wb.setCells('Sheet1', 'A1', rows as never); return wb }
const unseen = (tx: string, cat: string, val: string) => `<c:extLst><c:ext uri="{02D57815-91ED-43cb-92C2-25804820EDAC}" xmlns:c15="http://schemas.microsoft.com/office/drawing/2012/chart"><c15:filteredBarSeries><c15:ser><c:idx val="2"/><c:order val="2"/><c:tx>${str(tx)}</c:tx><c:cat>${str(cat)}</c:cat><c:val>${num(val)}</c:val></c15:ser></c15:filteredBarSeries></c:ext></c:extLst>`
const withUnseen = (ext: string) => bars(one()).replace('</c:barChart>', `${ext}</c:barChart>`)

it('keeps ranges in step when a hidden series cannot be followed, and says so', async () => {
  for (const ext of [unseen('Data!#REF!', 'Data!$A$2:$A$5', 'Data!$C$2:$C$5'), unseen('Data!$C$1', 'Data!$A$2:$B$5', 'Data!#REF!')]) {
    const { wb, warnings } = await open(withUnseen(ext))
    const c = wb.chart('Data', 1)
    expect(c.refs.map(writeRef)).toEqual(['Data!$B$1', 'Data!$A$2:$A$5', 'Data!$B$2:$B$5']); expect(places(parseXml(c.xml))).toHaveLength(3)
    expect(warnings).toEqual(['Charts in "Data" that lost series hidden by a filter, because their data could not be followed: 1.'])
    expect(await chartOut(wb)).toContain('<c:f>Data!$B$2:$B$5</c:f>')
  }
})

it('gives a new series a number that no hidden one has', async () => {
  const { wb } = await open(withUnseen(unseen('Data!$C$1', 'Data!$A$2:$A$5', 'Data!$C$2:$C$5')))
  wb.editChart('Data', 1, readEdit({ series: [{ values: 'B2:B5' }, { name: 'n', values: 'B2:B4' }] }))
  const doc = parseXml(wb.chart('Data', 1).xml)
  for (const name of ['idx', 'order']) { const list = all(doc, name).map(e => e.getAttribute('val')); expect(new Set(list).size).toBe(3) }
})

it('refuses a place outside the sheet', () => {
  const wb = fresh([[1], [2]])
  for (const at of ['ZZZ5', 'A9999999']) expect(() => wb.addChart('Sheet1', readNew({ type: 'lines', title: 'x', series: [{ values: 'A1:A2' }], at }))).toThrow()
  expect(wb.chartsIn('Sheet1')).toEqual([])
})

it('leaves out characters that would break the file, and keeps the others as text', async () => {
  const wb = fresh([['m', 'v'], ['a\u000bb', 1], ['<c> & \uE0000\uE001', 2]])
  wb.addChart('Sheet1', readNew({ type: 'columns', title: 't\u0001', categories: 'A2:A3', series: [{ values: 'B2:B3' }] }))
  const xml = await chartOut(wb)
  expect(xml).toContain('<c:v>ab</c:v>'); expect(xml).toContain('<c:v>&lt;c&gt; &amp; \uE0000\uE001</c:v>'); expect(xml).toContain('<a:t>t</a:t>')
})

it('turns a label with a lost link into rich text, the only text a label takes', async () => {
  const flags = '<c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/>'
  const { wb } = await open(bars(one(`<c:dLbls><c:dLbl><c:idx val="0"/><c:tx>${str('[1]Other!$A$1', 'hello')}</c:tx>${flags}</c:dLbl>${flags}</c:dLbls>`)))
  expect(wb.chart('Data', 1).xml).toMatch(/<c:dLbl><c:idx val="0"\/><c:tx><c:rich>.*hello.*<\/c:rich><\/c:tx>/)
})

it('takes out a chart it cannot draw when one of its series goes', async () => {
  const radar = space(`<c:radarChart><c:radarStyle val="marker"/>${one()}${ser(1, { val: num('Data!$C$2:$C$5') })}<c:axId val="1"/><c:axId val="2"/></c:radarChart>${AXES}`)
  const { wb } = await open(radar)
  wb.remove('Data', 'columns', 2, 1)
  expect(wb.chartsIn('Data')).toEqual([]); expect(wb.takeChartNotes()).toHaveLength(1)
})

it('changes the title of a pie that came with more than one series', async () => {
  const { wb } = await open(space(`<c:pieChart><c:varyColors val="1"/>${one()}${ser(1, { val: num('Data!$C$2:$C$5') })}</c:pieChart>`))
  wb.editChart('Data', 1, readEdit({ title: 'New', labels: 'percent' })); expect(wb.chartViews('Data')[0].title).toBe('New')
  expect(() => wb.editChart('Data', 1, readEdit({ series: [{ values: 'B2:B5' }, { values: 'C2:C5' }] }))).toThrow('one series')
})

it('carries stacking to the new type, and says what else goes', async () => {
  const { wb } = await open(bars(one()).replace('"clustered"', '"percentStacked"').replace('<c:valAx><c:axId val="2"/><c:scaling>', '<c:valAx><c:axId val="2"/><c:scaling><c:logBase val="10"/>'))
  expect(wb.editChart('Data', 1, readEdit({ type: 'area' }))).toEqual(['the logarithmic scale'])
  expect(wb.chartViews('Data')[0].groups![0]).toMatchObject({ kind: 'area', stack: 'percent' })
  expect(wb.editChart('Data', 1, readEdit({ type: 'pie' }))).toEqual(['stacking'])
})

it('colours the dots of a scatter without joining them', async () => {
  const dots = `<c:ser><c:idx val="0"/><c:order val="0"/><c:spPr><a:ln w="25400"><a:noFill/></a:ln></c:spPr><c:xVal>${num('Data!$B$2:$B$5')}</c:xVal><c:yVal>${num('Data!$C$2:$C$5')}</c:yVal></c:ser>`
  const { wb } = await open(space(`<c:scatterChart><c:scatterStyle val="lineMarker"/><c:varyColors val="0"/>${dots}<c:axId val="1"/><c:axId val="2"/></c:scatterChart>${AXES.replaceAll('catAx', 'valAx')}`))
  wb.editChart('Data', 1, readEdit({ colors: ['#ff0000'] }))
  expect(wb.chartViews('Data')[0].series![0]).toMatchObject({ noLine: true, color: '#ff0000' })
  wb.editChart('Data', 1, readEdit({ series: [{ values: 'C2:C5' }, { values: 'B2:B5' }] }))
  expect(wb.chartViews('Data')[0].series!.map(s => s.noLine)).toEqual([true, true])
})

it('writes categories of two levels as such, even when they start with a number', async () => {
  const wb = fresh([['y', 'm', 'v'], [2024, 'jan', 1], [2024, 'feb', 2]])
  wb.addChart('Sheet1', readNew({ type: 'columns', title: 't', categories: 'A2:B3', series: [{ values: 'C2:C3' }] }))
  expect(await chartOut(wb)).toContain('<c:multiLvlStrCache><c:ptCount val="2"/><c:lvl><c:pt idx="0"><c:v>jan</c:v></c:pt>')
})

it('keeps nothing of a change that failed', async () => {
  const { wb } = await open(bars(one()))
  const before = structuredClone(wb.chart('Data', 1))
  expect(() => wb.editChart('Data', 1, readEdit({ ranges: { 'B2:B5': 'C2:C5' }, series: [{ values: 'B2:C5' }] }))).toThrow()
  expect(wb.chart('Data', 1)).toEqual(before)
})

it('still lists overwritten cells when a script deletes a chart', async () => {
  const { snapshot } = await open(bars(one()))
  const out = await runScript({ snapshot, script: "const s = sheet('Data'); s.set('B2', 99); s.removeChart(1)" }, new AbortController().signal)
  expect(out.report).toContain('Data!B2: 10 became 99')
})

it('keeps a whole column whole when a row comes in at the top', async () => {
  const { wb } = await open(bars(ser(0, { cat: str('Data!$A:$A'), val: num('Data!$B:$B') })))
  wb.insert('Data', 'rows', 0, 1); expect(wb.chart('Data', 1).refs.map(writeRef)).toEqual(['Data!$A:$A', 'Data!$B:$B'])
  wb.insert('Data', 'columns', 0, 1); expect(wb.chart('Data', 1).refs.map(writeRef)).toEqual(['Data!$B:$B', 'Data!$C:$C'])
})

it('survives names that every object has, and too many areas', async () => {
  const { wb } = await open(bars(one()).replace('</c:chartSpace>', '<constructor><c:f>Data!$A$1</c:f></constructor></c:chartSpace>'))
  await exportXlsx(wb.snapshot())
  expect(readRef(Array(2000).fill('Data!A1').join(','), ['Data'])).toBeNull()
})

it('is not slowed down by hostile or large files', async () => {
  const zip = await JSZip.loadAsync(await fileWith())
  const path = 'xl/worksheets/sheet1.xml', sheet = await zip.file(path)!.async('string')
  zip.file(path, sheet.replace('<row ', `<row ${'a'.repeat(100_000)} `) + '<row '.repeat(20_000))
  const hostile = await zip.generateAsync({ type: 'nodebuffer' })
  let from = performance.now()
  await readCharts(hostile); expect(performance.now() - from).toBeLessThan(1500)
  const wb = fresh([['n', 'v'], ...Array.from({ length: 8000 }, (_, i) => [i % 10 ? 'x' : 'y', i])])
  wb.setTable('Sheet1', { r1: 0, c1: 0, r2: 8000, c2: 1 }); wb.setFilter('Sheet1', 0, { keep: true, values: ['y'] })
  wb.addChart('Sheet1', readNew({ type: 'lines', title: 't', series: [{ values: 'B2:B8001' }] }))
  from = performance.now()
  expect((await importXlsx(await exportXlsx(wb.snapshot()))).warnings).toEqual([]); expect(performance.now() - from).toBeLessThan(5000)
})

it('draws a date axis with very many points', () => {
  const wb = fresh([[1]])
  for (let i = 0; i < 180_000; i += 20_000) wb.setCells('Sheet1', `A${i + 1}`, Array.from({ length: 20_000 }, (_, k) => [i + k + 1, k]))
  wb.format('Sheet1', 'A1:A180000', { numFmt: 'yyyy-mm-dd' })
  const c = wb.chart('Sheet1', wb.addChart('Sheet1', readNew({ type: 'lines', title: 't', categories: 'A1:A180000', series: [{ values: 'B1:B180000' }] })))
  c.xml = c.xml.replaceAll('catAx', 'dateAx')
  expect(wb.chartViews('Sheet1')[0].drawn).toBe(true)
}, 20_000)
