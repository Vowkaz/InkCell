import { expect, it } from 'vitest'
import { exportXlsx, importXlsx } from '../server/files.ts'
import { writeRef } from '../server/chart-xml.ts'
import { Workbook } from '../server/workbook.ts'
import { bars, fileWith, num, partsOf, ser, SIMPLE, str } from './chart-files.ts'

const T = 'Data'
const open = async (charts = [SIMPLE]) => { const w = new Workbook((await importXlsx(await fileWith({ charts }))).snapshot); w.addTab('Other'); return w }
const refs = (w: Workbook, tab = T) => w.chartsIn(tab)[0].refs.map(writeRef)
const START = ['Data!$B$1', 'Data!$A$2:$A$5', 'Data!$B$2:$B$5', 'Data!$C$1', 'Data!$A$2:$A$5', 'Data!$C$2:$C$5']

it('moves ranges and place with rows and columns', async () => {
  const w = await open()
  expect(refs(w)).toEqual(START)
  w.insert(T, 'rows', 0, 2)
  expect(refs(w).slice(0, 3)).toEqual(['Data!$B$3', 'Data!$A$4:$A$7', 'Data!$B$4:$B$7'])
  expect(w.chartsIn(T)[0].at).toMatchObject({ r: 3, c: 4, w: 374, h: 310 })
  w.insert(T, 'rows', 5, 1); expect(refs(w)[2]).toBe('Data!$B$4:$B$8')
  w.insert(T, 'columns', 1, 1); expect(refs(w).slice(0, 3)).toEqual(['Data!$C$3', 'Data!$A$4:$A$8', 'Data!$C$4:$C$8'])
  w.remove(T, 'rows', 0, 2); w.remove(T, 'rows', 3, 1); w.remove(T, 'columns', 1, 1)
  expect(refs(w)).toEqual(START)
  expect(w.chartsIn(T)[0].at).toMatchObject({ r: 1, c: 4 })
  // Rows of another tab do not matter.
  w.insert('Other', 'rows', 0, 5); expect(refs(w)).toEqual(START)
  expect(w.takeChartNotes()).toEqual([])
})

it('keeps its size when rows and columns under it change', async () => {
  const drawing = async (w: Workbook) => Object.values(await partsOf(await exportXlsx(w.snapshot()), /drawings\/drawing\d+\.xml$/))[0]
  const w = await open()
  w.insert(T, 'rows', 0, 3)
  expect(await drawing(w)).toMatch(/twoCellAnchor.*<xdr:row>4<.*<xdr:row>19</)
  w.insert(T, 'rows', 10, 1)
  expect(await drawing(w)).toMatch(/oneCellAnchor.*<xdr:row>4<.*<xdr:ext cx="3562350" cy="2952750"\/>/)
})

it('goes to the nearest cell left when those under its corner are deleted', async () => {
  const w = await open()
  w.insert(T, 'columns', 3, 1); w.remove(T, 'columns', 4, 3)
  expect(w.chartsIn(T)[0].at).toMatchObject({ c: 4, dx: 0 })
  expect(refs(w)).toEqual(START)
})

it('follows the name of a tab', async () => {
  const w = await open()
  w.renameTab(T, "Joe's 2026")
  expect(refs(w, "Joe's 2026")[0]).toBe("'Joe''s 2026'!$B$1")
})

it('loses the series whose cells are deleted, and goes with the last one', async () => {
  const w = await open()
  w.remove(T, 'columns', 2, 1)
  expect(refs(w)).toEqual(START.slice(0, 3))
  expect(w.takeChartNotes()).toEqual(['Removed 1 series from the chart "Sales" in Data, because the data was deleted'])
  expect(w.chartsIn(T)[0].xml).not.toContain('South')
  w.remove(T, 'columns', 1, 1)
  expect(w.chartsIn(T)).toEqual([])
  expect(w.takeChartNotes()).toEqual(['Removed the chart "Sales" from Data, because its data was deleted'])
})

it('keeps a series that only lost its name or categories', async () => {
  const w = await open()
  w.remove(T, 'rows', 0, 1)
  expect(refs(w)).toEqual(['Data!$A$1:$A$4', 'Data!$B$1:$B$4', 'Data!$A$1:$A$4', 'Data!$C$1:$C$4'])
  w.remove(T, 'columns', 0, 1)
  expect(refs(w)).toEqual(['Data!$A$1:$A$4', 'Data!$B$1:$B$4'])
  expect(w.takeChartNotes()).toEqual([])
  const again = await importXlsx(await exportXlsx(w.snapshot()))
  expect(again.warnings).toEqual([]); expect(again.snapshot.tabs[0].charts).toHaveLength(1)
})

it('goes with its tab, and loses what read another one', async () => {
  const w = await open([bars(ser(0, { tx: str('Data!$B$1', 'North'), val: num('Data!$B$2:$B$5', 1) }))])
  const snap = w.snapshot()
  snap.tabs[1].charts = snap.tabs[0].charts; delete snap.tabs[0].charts
  const other = new Workbook(snap)
  other.deleteTab(T)
  expect(other.chartsIn('Other')).toEqual([])
  expect(other.takeChartNotes()).toHaveLength(1)
  w.deleteTab(T); expect(w.chartsIn('Other')).toEqual([])
})

it('keeps the chart when its cells are only cleared or sorted', async () => {
  const w = await open()
  w.sort(T, 'A2:C5', [{ column: 'B' }]); expect(refs(w)).toEqual(START)
  w.clear(T, 'A1:C5', false); expect(refs(w)).toEqual(START)
})

it('grows with its table, but not over a total', async () => {
  const w = await open()
  w.setTable(T, w.range(T, 'A1:C5'))
  w.setCells(T, 'A6', [['may', 1, 2]]); w.growTable(T, w.range(T, 'A6:C6'))
  expect(refs(w)[2]).toBe('Data!$B$2:$B$6')
  w.setCells(T, 'A7', [['jun', 1, 2], ['jul', 1, 2]]); w.setTable(T, w.range(T, 'A1:C8'))
  expect(refs(w)).toEqual(['Data!$B$1', 'Data!$A$2:$A$8', 'Data!$B$2:$B$8', 'Data!$C$1', 'Data!$A$2:$A$8', 'Data!$C$2:$C$8'])
  w.setCells(T, 'A9', [['Total', '=SUM(B2:B8)', '']]); w.growTable(T, w.range(T, 'A9:C9'))
  expect(refs(w)[2]).toBe('Data!$B$2:$B$8')
})

it('moves, resizes, changes ranges and is removed', async () => {
  const w = await open()
  w.placeChart(T, 1, { r: 8, c: 1, dx: 5, dy: 6, w: 10, h: 10 })
  expect(w.chartsIn(T)[0]).toMatchObject({ at: { r: 8, c: 1, dx: 5, dy: 6, w: 120, h: 80 } })
  expect(w.chartsIn(T)[0]).not.toHaveProperty('anchor')
  w.setChartRanges(T, 1, { 'A2:A5': 'A2:A9', 'Data!B2:B5': 'Data!B2:B9' })
  expect(refs(w)).toEqual(['Data!$B$1', 'Data!$A$2:$A$9', 'Data!$B$2:$B$9', 'Data!$C$1', 'Data!$A$2:$A$9', 'Data!$C$2:$C$5'])
  expect(() => w.setChartRanges(T, 1, { 'D1:D2': 'D1:D3' })).toThrow(/does not use Data!\$D\$1:\$D\$2\. It uses/)
  expect(() => w.setChartRanges(T, 1, { 'A2:A9': 'nope' })).toThrow(/not a range/)
  expect(() => w.placeChart(T, 7, {})).toThrow('There is no chart 7 in Data. Charts: 1.')
  w.removeChart(T, 1); expect(w.chartsIn(T)).toEqual([]); expect(() => w.removeChart(T, 1)).toThrow('There is no chart in Data.')
  expect(w.snapshot().nextChart).toBe(2)
})
