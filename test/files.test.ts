import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { expect, it } from 'vitest'
import { display } from '../shared/format.ts'
import { exportCsv, exportXlsx, importCsv, importXlsx } from '../server/files.ts'
import { Workbook } from '../server/workbook.ts'

const row = (s: ReturnType<Workbook['snapshot']>, tab: string, r: number, n: number) => { const w = new Workbook(s); return w.view(tab, { r1: r, r2: r, c1: 0, c2: n - 1 })[0] }

it('round-trips xlsx with formulas, formats, dates, text codes and tabs', async () => {
  const w = new Workbook(Workbook.empty())
  w.setCells('Sheet1', 'A1', [['Código', 'Preço', 'Data', 'Total', 'OK'], ['00123', 10.5, '2026-01-31', '=B2*2', true]])
  w.format('Sheet1', 'A1:E1', { bold: true, bg: '#e0e0e0', color: '#112233', align: 'center' })
  w.format('Sheet1', 'B2', { numFmt: '"R$" #,##0.00' }); w.addTab('Dois'); w.setCells('Dois', 'B2', [['=Sheet1!D2+1']])
  const { snapshot, warnings } = await importXlsx(await exportXlsx(w.snapshot()))
  expect(warnings).toEqual([])
  expect(row(snapshot, 'Sheet1', 1, 5).map(c => display(c))).toEqual(['00123', 'R$ 10.50', '2026-01-31', '21', 'TRUE'])
  expect(row(snapshot, 'Sheet1', 0, 1)[0].s).toEqual({ bold: true, bg: '#e0e0e0', color: '#112233', align: 'center' })
  expect(row(snapshot, 'Dois', 1, 2)[1]).toMatchObject({ v: 22, f: '=Sheet1!D2+1' })
})

it('reads Excel dates, shared formulas and merged cells, and warns about losses', async () => {
  const f = new ExcelJS.Workbook(); const ws = f.addWorksheet('P')
  ws.addRow([new Date(Date.UTC(2026, 0, 31)), 2]); ws.addRow([null, 3]); ws.fillFormula('C1:C2', 'B1*2', [4, 6])
  ws.getCell('A4').value = 'm'; ws.mergeCells('A4:B4'); ws.getCell('A5').value = '=not a formula'
  const { snapshot, warnings } = await importXlsx(Buffer.from(await f.xlsx.writeBuffer()))
  expect(row(snapshot, 'P', 0, 3).map(c => display(c))).toEqual(['2026-01-31', '2', '4'])
  expect(row(snapshot, 'P', 1, 3)[2].v).toBe(6)
  expect(row(snapshot, 'P', 3, 2).map(c => c.v)).toEqual(['m', null])
  expect(row(snapshot, 'P', 4, 1)[0].v).toBe('=not a formula')
  expect(warnings.join()).toMatch(/Merged/)
  await expect(importXlsx(Buffer.from('nope'))).rejects.toThrow(/could not be read/)
})

it('reads Brazilian csv files in either encoding', () => {
  const text = 'Item;Preço;CNPJ\r\n"a; ""b""";1.234,56;00012345000199\r\nc;1.500;=1+1\r\n'
  for (const enc of ['utf8', 'latin1'] as const) {
    const { snapshot } = importCsv(Buffer.from(text, enc), 'x')
    expect(row(snapshot, 'x', 0, 3).map(c => c.v)).toEqual(['Item', 'Preço', 'CNPJ'])
    expect(row(snapshot, 'x', 1, 3).map(c => c.v)).toEqual(['a; "b"', 1234.56, '00012345000199'])
    expect(row(snapshot, 'x', 2, 3).map(c => c.v)).toEqual(['c', 1500, '=1+1'])
  }
})

it('round-trips csv', () => {
  const src = 'a,"b,1","l1\nl2"\r\n1.5,2026-01-31,007'
  expect(exportCsv(importCsv(Buffer.from(src), 'x').snapshot, 'x')).toBe('\uFEFF' + src)
})

const LIST = [['Name', 'City', 'When'], ['Bia', 'Natal', '2026-01-31'], ['Ana', 'Recife', '2026-02-01'], ['Caio', '', '2026-02-01'], ['Davi', 'A & <B>', '2026-03-01']]
const listed = (cells: (string | number)[][]) => {
  const w = new Workbook(Workbook.empty())
  w.setCells('Sheet1', 'B2', cells); w.setTable('Sheet1', w.range('Sheet1', 'B2:D6'))
  return w
}

it('round-trips a table with its filters', async () => {
  const w = listed(LIST)
  w.setFilter('Sheet1', 2, { keep: false, values: ['Natal'] }); w.setFilter('Sheet1', 3, { keep: true, values: ['2026-02-01', '2026-03-01'] })
  const xlsx = await exportXlsx(w.snapshot())
  const f = new ExcelJS.Workbook(); await f.xlsx.load(xlsx as never)
  expect([2, 3, 4, 5, 6].map(r => !!f.worksheets[0].getRow(r).hidden)).toEqual([false, true, false, false, false])
  const back = new Workbook((await importXlsx(xlsx)).snapshot)
  expect(back.tabInfo()[0].tables).toEqual([{ r1: 1, c1: 1, r2: 5, c2: 3, filters: { 2: { keep: true, values: ['Recife', '', 'A & <B>'] }, 3: { keep: true, values: ['2026-02-01', '2026-03-01'] } } }])
  expect(back.hiddenRows('Sheet1')).toEqual(w.hiddenRows('Sheet1'))
})

it('keeps only the filter when the headers cannot be those of an Excel table', async () => {
  for (const heads of [['Name', 'name', 'When'], ['Name', '', 'When'], [2025, 'City', 'When'], ['Name', 'Ci\nty', 'When']]) {
    const w = listed([heads, ...LIST.slice(1)])
    w.setFilter('Sheet1', 2, { keep: true, values: ['Natal'] })
    const xlsx = await exportXlsx(w.snapshot())
    const f = new ExcelJS.Workbook(); await f.xlsx.load(xlsx as never)
    expect(f.worksheets[0].getTables()).toHaveLength(0)
    const back = new Workbook((await importXlsx(xlsx)).snapshot)
    expect(back.tabInfo()[0].tables).toEqual(w.tabInfo()[0].tables)
    expect(back.view('Sheet1', { r1: 1, r2: 1, c1: 1, c2: 3 })[0].map(c => c.v)).toEqual(heads.map(h => h || null))
  }
})

it('round-trips several tables of a sheet, with one filter for those that Excel takes no table for', async () => {
  const w = new Workbook(Workbook.empty())
  w.setCells('Sheet1', 'A1', LIST); w.setCells('Sheet1', 'E1', [['Kind', 'Value'], ['x', 1], ['y', 2]])
  w.setCells('Sheet1', 'A8', [['FIRST', null], ['a', 1], ['b', 2]]); w.setCells('Sheet1', 'A12', [['SECOND', null], ['c', 1], ['d', 2], ['e', 3]])
  for (const x of ['A1:C5', 'E1:F3', 'A8:B10', 'A12:B15']) w.setTable('Sheet1', w.range('Sheet1', x))
  w.setFilter('Sheet1', 0, { keep: true, values: ['Ana'] }, 0); w.setFilter('Sheet1', 4, { keep: true, values: ['y'] }); w.setFilter('Sheet1', 0, { keep: true, values: ['b'] }, 8)
  const back = new Workbook((await importXlsx(await exportXlsx(w.snapshot()))).snapshot)
  expect(back.tabInfo()[0].tables).toEqual(w.tabInfo()[0].tables!.slice(0, 3)); expect(back.hiddenRows('Sheet1')).toEqual([[1, 1], [3, 4], [8, 8]])
  w.setFilter('Sheet1', 0, { keep: true, values: ['d'] }, 12); w.setFilter('Sheet1', 1, { keep: true, values: ['2'] }, 12)
  const other = new Workbook((await importXlsx(await exportXlsx(w.snapshot()))).snapshot)
  // The list left without a filter shows all its rows.
  expect(other.tabInfo()[0].tables).toHaveLength(3); expect(other.hiddenRows('Sheet1')).toEqual([[1, 1], [3, 4], [12, 12], [14, 14]])
})

it('opens filters by rules it does not know, from the rows left on screen', async () => {
  const w = listed(LIST)
  w.setFilter('Sheet1', 2, { keep: true, values: ['Recife'] })
  const zip = await JSZip.loadAsync(await exportXlsx(w.snapshot()))
  const path = 'xl/tables/table1.xml'
  const xml = await zip.file(path)!.async('string')
  for (const rule of ['<top10 val="1"/>', '<dynamicFilter type="aboveAverage"/>', '<filters><dateGroupItem year="2026" dateTimeGrouping="year"/></filters>', '<customFilters><customFilter operator="greaterThan" val="1"/></customFilters>']) {
    zip.file(path, xml.replace(/<filters>.*<\/filters>/, rule))
    const { snapshot } = await importXlsx(await zip.generateAsync({ type: 'nodebuffer' }))
    expect(new Workbook(snapshot).hiddenRows('Sheet1'), rule).toEqual([[2, 2], [4, 5]])
  }
})

it('round-trips column widths and row heights, and leaves out heights nobody chose', async () => {
  const w = new Workbook(Workbook.empty())
  w.setCells('Sheet1', 'A1', [['a'], ['b']]); w.setWidth('Sheet1', 'A', 200); w.setHeight('Sheet1', '2', 61); w.setHeight('Sheet1', '9', 21)
  const xlsx = await exportXlsx(w.snapshot())
  expect((await importXlsx(xlsx)).snapshot.tabs[0]).toMatchObject({ widths: { 0: 200 }, heights: { 1: 61, 8: 21 } })
  const zip = await JSZip.loadAsync(xlsx), path = 'xl/worksheets/sheet1.xml'
  zip.file(path, (await zip.file(path)!.async('string')).replaceAll(' customHeight="1"', ''))
  expect((await importXlsx(await zip.generateAsync({ type: 'nodebuffer' }))).snapshot.tabs[0].heights).toBeUndefined()
})
