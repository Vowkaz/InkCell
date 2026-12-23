import ExcelJS from 'exceljs'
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
