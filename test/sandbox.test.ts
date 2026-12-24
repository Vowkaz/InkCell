import { expect, it } from 'vitest'
import type { Raw } from '../shared/types.ts'
import { describe as describeBook } from '../server/context.ts'
import { runScript } from '../server/sandbox.ts'
import { importXlsx } from '../server/files.ts'
import { Workbook } from '../server/workbook.ts'
import { fileWith } from './chart-files.ts'

const book = (cells: Raw[][]) => { const w = new Workbook(Workbook.empty()); w.setCells('Sheet1', 'A1', cells); return w }
const run = (cells: Raw[][], script: string, signal = new AbortController().signal) => runScript({ snapshot: book(cells).snapshot(), script }, signal)
const DATA = [['Item', 'Cost', 'When'], ['a', 2, '2026-01-31'], ['b', 4, '2026-02-01']]

it('covers the whole script API', async () => {
  const out = await run(DATA, `
    const s = sheet('sheet1')
    log(s.name, s.rows, s.cols, s.get('A2:C2'), tabs(), find('b'), calc('=SUM(B:B)', 'Sheet1'))
    s.set('D1', 'Double'); s.set('D2', '=B2*2'); s.fill('D2', 'D2:D' + s.rows); s.format('D1', { bold: true }); s.width('D', 90); s.height(1, 60); s.height('2:3', 40)
    log(s.formulas('D3'), s.get('D3'))
    s.sort('A2:D3', { column: 'B', descending: true }); s.insertRows(1, 2); s.deleteRows(1); s.insertColumns('A'); s.deleteColumns('A')
    const t = addTab('New'); t.set('A1', [1, 2]); t.rename('Other'); t.set('A2', 3); t.clear('B1'); s.fill('A2:A3', 'C1', { sheet: 'Other', valuesOnly: true })
    addTab('Gone').delete()`)
  expect(out.error).toBeNull()
  expect(out.report).toContain('Sheet1 3 3 [["a",2,"2026-01-31"]] [{"name":"Sheet1","rows":3,"cols":3}] [{"tab":"Sheet1","cell":"A3","value":"b"}] 6')
  expect(out.report).toContain('[["=B3*2"]] [[8]]')
  const w = new Workbook(out.snapshot)
  expect(w.tabInfo().map(t => t.name)).toEqual(['Sheet1', 'Other'])
  expect(w.tabInfo()[0].heights).toEqual({ 1: 60, 2: 40, 3: 40 })
  expect(w.view('Sheet1', w.range('Sheet1', 'A3:D3'))[0].map(c => c.v)).toEqual(['b', 4, 46054, 8])
  expect(out.summary).toEqual(expect.arrayContaining(['Resized rows in Sheet1', 'Sorted A2:D3 in Sheet1', 'Inserted 2 rows in Sheet1', 'Deleted 1 row in Sheet1', 'Added tab New']))
})

it('gives scripts no way out', async () => {
  const names = ['process', 'require', 'fetch', 'module', '__host', 'setTimeout', 'WebAssembly']
  const out = await run([['x']], `log(${JSON.stringify(names)}.filter(n => typeof globalThis[n] !== 'undefined').length, typeof (0, eval)('typeof process'), Function('return typeof process')())`)
  expect(out.error).toBeNull()
  expect(out.report).toContain('0 string undefined')
  expect((await run([['x']], 'import("fs")')).changed).toBe(false)
})

it('stops scripts on request', async () => {
  const stop = new AbortController()
  setTimeout(() => stop.abort(), 300)
  const t = Date.now()
  expect((await run([['x']], 'for (;;) {}', stop.signal)).error).toBe('Stopped.')
  expect(Date.now() - t).toBeLessThan(5000)
})

it('explains mistakes with their line', async () => {
  for (const [code, message] of [
    ['\nsheet("Nope")', /no tab named "Nope".*line 2/], ['sheet("Sheet1").format("A1", { colour: "red" })', /colour/], ['sheet("Sheet1").set("A1", [[{}]])', /Cells take/],
    ['let x = ;', /SyntaxError/], ['sheet("Sheet1").insertRows(0)', /from 1/],
  ] as const) expect((await run([['x']], code)).error).toMatch(message)
})

it('reports overwritten cells and new formula errors', async () => {
  const { report } = await run(DATA, 'sheet("Sheet1").set("B2", [[9], ["=1/0"]])')
  expect(report).toMatch(/2 cells that already had content:\nSheet1!B2: 2 became 9/)
  expect(report).toMatch(/before="0" after="1">\nSheet1!B3 #DIV\/0!/)
})

it('reports results that were recalculated in cells the script did not write', async () => {
  const out = await run([[1, '=A1*2']], 'sheet("Sheet1").set("A1", 3)')
  expect(out.summary).toEqual(['Changed A1 in Sheet1', 'Recalculated B1 in Sheet1'])
  expect(out.changes).toEqual([{ tab: 'Sheet1', r1: 0, c1: 0, r2: 0, c2: 0 }, { tab: 'Sheet1', r1: 0, c1: 1, r2: 0, c2: 1 }])
  expect(out.report).toContain('<recalculated count="1">\nSheet1!B1: 2 became 6\n</recalculated>')
  expect(out.report).toContain('1 cells that already had content')
  expect((await run([[1, '=A1*2']], 'sheet("Sheet1").set("D1", 3)')).report).toContain('<recalculated count="0">\nNone.')
})

it('merges cell-by-cell writes into ranges, on 10,000 rows', async () => {
  const out = await run([['h']], 'const s = sheet("Sheet1"); for (let r = 2; r <= 10001; r++) { s.set("A" + r, r); s.set("B" + r, "x" + r) }')
  expect(out.error).toBeNull()
  expect(out.changes).toEqual([{ tab: 'Sheet1', r1: 1, c1: 0, r2: 10000, c2: 1 }])
}, 40_000)

it('describes small tabs whole and large ones as a sample with a profile', () => {
  expect(describeBook(book(DATA))).toContain('2\ta\t2\t2026-01-31')
  const big = describeBook(book([['Id', 'Kind'], ...Array.from({ length: 5000 }, (_, i) => [i, i % 2 ? 'odd' : 'even'])]))
  expect(big.length).toBeLessThan(5000)
  expect(big).toMatch(/A: 5000 number; 0 to 4999[^]*B: 5000 text; only these values: "even", "odd"/)
})

it('makes, filters and removes tables', async () => {
  const out = await run(DATA, `
    const s = sheet('Sheet1')
    log(s.tables()); s.table('A1:C3'); s.filter('B', [4]); s.filter('C', ['2026-02-01'], 'C2'); log(s.tables()); s.filter('C', null)`)
  expect(out.error).toBeNull(); expect(out.changed).toBe(true); expect(out.changes).toEqual([])
  expect(out.report).toContain('[]\n[{"range":"A1:C3","filters":{"B":1,"C":1}}]')
  expect(out.summary).toEqual(['Made A1:C3 a table in Sheet1', 'Filtered column B in Sheet1', 'Filtered column C in Sheet1', 'Removed the filter from column C in Sheet1'])
  const w = new Workbook(out.snapshot)
  expect(w.hiddenRows('Sheet1')).toEqual([[1, 1]])
  expect(describeBook(w)).toContain('tables="A1:C3 filtered by B"')
  const gone = await runScript({ snapshot: out.snapshot, script: 'sheet("Sheet1").removeTable()' }, new AbortController().signal)
  expect(new Workbook(gone.snapshot).tabInfo()[0].tables).toBeUndefined()
  for (const [code, message] of [["s.table('A1')", /No list/], ["s.filter('B', [4])", /no table/], ["s.table('A1:C3'); s.filter('B', [9])", /has no 9/], ["s.table('A1:C3'); s.filter('B', [])", /at least one/], ["s.table('A1:B3'); s.filter('C', ['x'])", /outside|has no/]] as const) {
    expect((await run(DATA, `const s = sheet('Sheet1'); ${code}`)).error).toMatch(message)
  }
})

it('gives scripts what was read from the PDFs', async () => {
  const doc = { file: 'a.pdf', kind: null, issuer: 'Banco', taxId: null, holder: null, period: null, items: [{ page: 2, section: null, code: null, label: 'CDB', source: null, values: [{ name: 'Saldo', value: 1.5 }], doubt: null }] }
  const out = await runScript({ snapshot: Workbook.empty(), documents: [doc], script: 'sheet("Sheet1").set("A1", documents[0].items[0].values[0].value)' }, new AbortController().signal)
  expect(out.error).toBeNull(); expect(out.snapshot.tabs[0].cells[0][0]).toBe(1.5)
  expect((await run([['x']], 'log(documents.length)')).report).toContain('<log>\n0\n</log>')
})

it('tells when a chart goes with its data', async () => {
  const { snapshot } = await importXlsx(await fileWith())
  const out = await runScript({ snapshot, script: "sheet('Data').deleteColumns('B', 2)" }, new AbortController().signal)
  expect(out.snapshot.tabs[0].charts).toBeUndefined()
  expect(out.summary).toEqual(['Deleted 2 columns in Data', 'Removed the chart "Sales" from Data, because its data was deleted'])
})
