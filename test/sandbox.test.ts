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

const charted = async () => (await importXlsx(await fileWith())).snapshot
const on = (snapshot: Awaited<ReturnType<typeof charted>>, script: string) => runScript({ snapshot, script }, new AbortController().signal)

it('shows charts to Claude and lets scripts change their ranges', async () => {
  const snapshot = await charted()
  expect(describeBook(new Workbook(snapshot))).toContain('<charts>\nchart 1 "Sales": columns, covers E2:H13, reads Data!B1 Data!A2:A5 Data!B2:B5 Data!C1 Data!C2:C5\n</charts>\n</tab>')
  const out = await on(snapshot, `const s = sheet('Data'); log(s.charts())
    s.set('A6', [['may', 'x', 7]]); s.editChart(1, { ranges: { 'Data!A2:A5': 'Data!A2:A6', 'B2:B5': 'B2:B6' } })`)
  expect(out.error).toBeNull()
  expect(out.report).toContain('{"id":1,"type":"columns","title":"Sales","covers":"E2:H13","series":[{"name":"Data!B1","categories":"Data!A2:A5","values":"Data!B2:B5"},{"name":"Data!C1","categories":"Data!A2:A5","values":"Data!C2:C5"}],"ranges":["Data!B1","Data!A2:A5","Data!B2:B5","Data!C1","Data!C2:C5"]}')
  expect(out.summary).toEqual(['Changed the chart "Sales" in Data', 'Changed A6:C6 in Data'])
  expect(out.report).toContain('North, values Data!B2:B6: 10, 30, 25, 50, x')
  expect(out.report).toContain('Check: "North" has text where numbers go: 1.')
  expect(out.report).toContain('Check: "South" has 4 values and 5 categories.')
  expect(out.report).toContain('Chart 1 "Sales" in Data reads Data!C2:C5, and row 6 right after it was written.')
  expect(out.report).not.toContain('reads Data!B2:B6, and')
})

it('says what is wrong with a change to a chart', async () => {
  const snapshot = await charted()
  for (const [script, error] of [["editChart(9, { ranges: { 'B2:B5': 'B2:B6' } })", /no chart 9/], ["editChart(1, { ranges: { 'D2:D5': 'B2:B6' } })", /does not use/], ['editChart(1, { colour: 1 })', /Unrecognized key: "colour"/], ['editChart(1, { ranges: { "B2:B5": 5 } })', /expected string/]] as const) expect((await on(snapshot, `sheet('Data').${script}`)).error).toMatch(error)
})

it('says when a script writes under a chart that it changed', async () => {
  const out = await on(await charted(), "const s = sheet('Data'); s.set('F4', 1); s.editChart(1, { ranges: { 'B2:B5': 'B2:B4' } })")
  expect(out.report).toContain('Check: It covers 1 cells that have content.')
})

it('creates, changes and removes charts, and says so', async () => {
  const snapshot = await charted()
  const out = await on(snapshot, `const s = sheet('Data')
    const id = s.chart({ type: 'pie', title: 'Share', categories: 'A2:A5', series: [{ name: 'Data!B1', values: 'B2:B5' }] })
    s.editChart(id, { title: 'Share of North' }); s.editChart(1, { type: 'lines' })
    const gone = s.chart({ type: 'bars', title: 'x', series: [{ values: 'B2:B5' }] }); s.removeChart(gone); log(id, gone)`)
  expect(out.error).toBeNull()
  expect(out.summary).toEqual(['Changed the chart "Sales" in Data', 'Created the chart "Share of North" in Data'])
  expect(out.changes.map(c => c.chart)).toEqual([1, 2])
  expect(out.report).toContain('Chart 2 "Share of North" in Data: pie')
  expect(out.report).toContain('North, values Data!B2:B5: 10, 30, 25, 50')
  expect((await on(snapshot, "sheet('Data').removeChart(1)")).summary).toEqual(['Deleted the chart "Sales" from Data'])
  expect((await on(snapshot, "sheet('Data').chart({ type: 'radar' })")).error).toMatch(/s\.chart: type/)
})
