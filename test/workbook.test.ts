import { describe, expect, it } from 'vitest'
import { parseRange } from '../shared/a1.ts'
import type { Raw } from '../shared/types.ts'
import { Workbook } from '../server/workbook.ts'

const T = 'Sheet1'
const make = (cells: Raw[][] = []) => { const w = new Workbook(Workbook.empty()); if (cells.length) w.setCells(T, 'A1', cells); w.takeChanges(); return w }
const vals = (w: Workbook, range: string, tab = T) => w.view(tab, w.range(tab, range)).map(r => r.map(c => c.v))
const forms = (w: Workbook, range: string) => w.view(T, w.range(T, range)).map(r => r.map(c => c.f))

describe('ranges', () => {
  it('parses cells, blocks, whole columns and rows', () => {
    const used = { rows: 10, cols: 4 }
    expect(parseRange('B2', used)).toEqual({ r1: 1, c1: 1, r2: 1, c2: 1 })
    expect(parseRange('C5:$B$2', used)).toEqual({ r1: 1, c1: 1, r2: 4, c2: 2 })
    expect(parseRange('B:C', used)).toEqual({ r1: 0, c1: 1, r2: 9, c2: 2 })
    expect(parseRange('3:5', used)).toEqual({ r1: 2, c1: 0, r2: 4, c2: 3 })
    for (const bad of ['', 'B', '5', 'B2:C', 'A0', 'x!A1']) expect(() => parseRange(bad, used)).toThrow()
  })
})

describe('cells', () => {
  it('calculates formulas and reports errors', () => {
    const w = make([['a', 10], ['b', 20]])
    expect(w.setCells(T, 'B3', [['=SUM(B1:B2)'], ['=1/0']])).toEqual(['B4 #DIV/0! (=1/0)'])
    expect(vals(w, 'B3')).toEqual([[30]])
  })
  it('keeps codes and long ids as text', () => {
    const w = make([['00123', '12345678901234567890', '+5511999', '42']])
    expect(vals(w, 'A1:D1')).toEqual([['00123', '12345678901234567890', '+5511999', 42]])
  })
  it('turns dates and percentages into formatted numbers', () => {
    const w = make([['2026-01-31', '31/01/2026', '10%', '=A1+1']])
    const [a, b, c, d] = w.view(T, w.range(T, 'A1:D1'))[0]
    expect(a.v).toBe(46053); expect(a.s?.numFmt).toBe('yyyy-mm-dd')
    expect(b.v).toBe(46053); expect(b.s?.numFmt).toBe('dd/mm/yyyy')
    expect(c.v).toBeCloseTo(0.1); expect(c.s?.numFmt).toBe('0%')
    expect(d.v).toBe(46054)
  })
  it('rejects unknown tabs and out-of-bounds writes', () => {
    const w = make()
    expect(() => w.setCells('Nope', 'A1', [[1]])).toThrow(/no tab named/)
    expect(() => w.setCells(T, 'A200001', [[1]])).toThrow(/at most/)
  })
})

describe('fill and sort', () => {
  it('fills a formula down with moving and fixed references', () => {
    const w = make([[1, 2], [2, null], [3, null]])
    w.setCells(T, 'C1', [['=A1*$B$1']])
    w.fill(T, 'C1', 'C1:C3', false)
    expect(forms(w, 'C1:C3')).toEqual([['=A1*$B$1'], ['=A2*$B$1'], ['=A3*$B$1']])
    expect(vals(w, 'C1:C3')).toEqual([[2], [4], [6]])
  })
  it('fills away from the source and across tabs', () => {
    const w = make([[1], [2], [3], [4]])
    w.setCells(T, 'B1', [['=A1*10']])
    w.fill(T, 'B1', 'B2:B4', false)
    expect(vals(w, 'B1:B4')).toEqual([[10], [20], [30], [40]])
    w.addTab('Copy')
    w.fill(T, 'A1:A4', 'A1', true, 'Copy')
    expect(vals(w, 'A1:A4', 'Copy')).toEqual([[1], [2], [3], [4]])
  })
  it('pastes values only, in place', () => {
    const w = make([['ana', '=UPPER(A1)'], ['007', '=A2']])
    w.fill(T, 'B1:B2', 'B1', true)
    expect(forms(w, 'B1:B2')).toEqual([[undefined], [undefined]])
    expect(vals(w, 'B1:B2')).toEqual([['ANA'], ['007']])
  })
  it('sorts rows with their formulas and styles, blanks last', () => {
    const w = make([['b', 2, '=B1*10'], ['c', null, 0], ['a', 3, '=B3*10']])
    w.format(T, 'A3', { bold: true })
    w.sort(T, 'A1:C3', [{ column: 'B', descending: true }])
    expect(vals(w, 'A1:C3')).toEqual([['a', 3, 30], ['b', 2, 20], ['c', null, 0]])
    expect(forms(w, 'C1:C2')).toEqual([['=B1*10'], ['=B2*10']])
    expect(w.view(T, w.range(T, 'A1'))[0][0].s).toEqual({ bold: true })
  })
})

describe('structure', () => {
  it('moves references, styles, widths and changes on insert', () => {
    const w = make([[1, 2], [3, 4], ['=SUM(A1:A2)', null]])
    w.format(T, 'A2', { bold: true }); w.setWidth(T, 'B', 200); w.takeChanges()
    w.setCells(T, 'A2', [[30]])
    w.insert(T, 'rows', 1, 2)
    expect(w.view(T, w.range(T, 'A5'))[0][0]).toMatchObject({ v: 31, f: '=SUM(A1:A4)' })
    expect(w.view(T, w.range(T, 'A4'))[0][0].s).toEqual({ bold: true })
    expect(w.takeChanges()).toContainEqual({ tab: T, r1: 3, c1: 0, r2: 3, c2: 0 })
    w.insert(T, 'columns', 0, 1)
    expect(w.tabInfo()[0].widths).toEqual({ 2: 200 })
  })
  it('moves row heights with their rows, within limits', () => {
    const w = make([[1], [2], [3], [4]])
    w.setHeight(T, '2:3', 60); w.setHeight(T, '4', 5); w.setHeight(T, '1', 9999)
    expect(w.tabInfo()[0].heights).toEqual({ 0: 545, 1: 60, 2: 60, 3: 21 })
    w.insert(T, 'rows', 2, 2); expect(w.tabInfo()[0].heights).toEqual({ 0: 545, 1: 60, 4: 60, 5: 21 })
    w.remove(T, 'rows', 0, 2); expect(w.tabInfo()[0].heights).toEqual({ 2: 60, 3: 21 })
  })
  it('removes rows and columns and clips recorded changes', () => {
    const w = make([[1], [2], [3], [4], ['=SUM(A1:A4)']])
    w.format(T, 'A2:A4', { italic: true })
    w.remove(T, 'rows', 1, 2)
    expect(vals(w, 'A1:A3')).toEqual([[1], [4], [5]])
    expect(w.takeChanges()).toEqual([{ tab: T, r1: 1, c1: 0, r2: 1, c2: 0 }])
  })
  it('manages tabs and keeps cross-tab formulas', () => {
    const w = make([[5]])
    w.addTab('Resumo'); w.setCells('resumo', 'A1', [['=Sheet1!A1*2']])
    w.renameTab(T, 'Dados 2026')
    expect(vals(w, 'A1', 'Resumo')).toEqual([[10]])
    expect(() => w.addTab('RESUMO')).toThrow(/already/)
    w.deleteTab('Resumo')
    expect(() => w.deleteTab('Dados 2026')).toThrow(/at least one/)
  })
})

describe('recalculated cells', () => {
  const after = (w: Workbook, edit: () => void) => { w.trackValues(); edit(); return w.recalculated(w.takeChanges()) }

  it('lists results that changed in other cells and tabs, but not the cells written', () => {
    const w = make([[1, '=A1*2', '=5+5']])
    w.addTab('Resumo'); w.setCells('Resumo', 'A1', [['Total', '=SUM(Sheet1!A:A)']]); w.takeChanges()
    expect(after(w, () => w.setCells(T, 'A1', [[4]]))).toEqual({
      changes: [{ tab: 'Resumo', r1: 0, c1: 1, r2: 0, c2: 1 }, { tab: T, r1: 0, c1: 1, r2: 0, c2: 1 }],
      count: 2, list: ['Sheet1!B1: 2 became 8', 'Resumo!B1: 1 became 4'],
    })
  })
  it('does not count cells that only moved', () => {
    const w = make([[1, 'x'], [2, 'y'], ['=SUM(A1:A2)', '=A1']])
    expect(after(w, () => { w.insert(T, 'rows', 1, 2); w.insert(T, 'columns', 0, 1); w.renameTab(T, 'Dados') }).count).toBe(0)
    expect(after(w, () => w.remove('Dados', 'rows', 3, 1)).list).toEqual(['Dados!B4: 3 became 1'])
  })
  it('leaves out formulas that change on their own, and what depends on them', () => {
    const w = make([['=RAND()', 1], ['=A1+1', 2], ['=SUM(A1:A2)', '=SUM(B1:B2)']])
    expect(after(w, () => w.setCells(T, 'B1', [[5]])).list).toEqual(['Sheet1!B3: 3 became 7'])
  })
})

it('round-trips through a snapshot', () => {
  const w = make([['x', '00123', '=1+1', true]])
  w.format(T, 'D9', { bg: '#ff0000' }); w.setWidth(T, 'A', 90); w.setHeight(T, '3', 60); w.addTab('Vazia')
  const snap = JSON.parse(JSON.stringify(w.snapshot()))
  const again = new Workbook(snap)
  expect(again.snapshot()).toEqual(snap)
  expect(vals(again, 'A1:D1')).toEqual([['x', '00123', 2, true]])
  expect(again.view(T, again.range(T, 'D9'))[0][0].s).toEqual({ bg: '#ff0000' })
})

it('handles 10,000 rows', () => {
  const w = make(Array.from({ length: 10_000 }, (_, i) => [i, `item ${i}`]))
  w.setCells(T, 'C1', [['=A1*2']]); w.fill(T, 'C1', 'C:C', false); w.sort(T, 'A1:C10000', [{ column: 'A', descending: true }])
  expect(vals(w, 'C1')).toEqual([[19998]])
  expect(w.search('item 9999')).toHaveLength(1)
}, 20_000)

describe('tables', () => {
  const LIST = [['Name', 'City', 'Value'], ['Bia', 'Natal', 800], ['Ana', 'Recife', 1200], ['Caio', 'Natal', null], ['Davi', 'recife', 50]]
  const list = () => { const w = make(LIST); w.setTable(T, w.range(T, 'A1:C5')); return w }
  const table = (w: Workbook) => w.tabInfo()[0].tables?.[0]
  const only = (...values: string[]) => ({ keep: true, values })

  it('finds the list around a cell, without its title and total', () => {
    const w = make([['Sales 2026'], ...LIST, [null, 'Total', '=SUM(C3:C6)'], [], ['Note']])
    expect(w.detectTable(T, w.range(T, 'B4'))).toEqual({ r1: 1, c1: 0, r2: 5, c2: 2 })
    expect(w.detectTable(T, w.range(T, 'A2:B4'))).toEqual({ r1: 1, c1: 0, r2: 3, c2: 1 })
    expect(() => w.detectTable(T, w.range(T, 'H20'))).toThrow(/No list was found/)
    expect(() => w.setTable(T, w.range(T, 'A2:C2'))).toThrow(/No list was found/)
  })
  it('keeps a running total in the last row as data', () => {
    const w = make([['V', 'Sum'], [1, '=SUM(A$2:A2)'], [2, '=SUM(A$2:A3)'], [3, '=SUM(A$2:A4)']])
    expect(w.detectTable(T, w.range(T, 'A1')).r2).toBe(3)
  })
  it('sorts whole rows and leaves the header', () => {
    const w = list()
    w.sortTable(T, 2, true)
    expect(vals(w, 'A1:C5')).toEqual([LIST[0], LIST[2], LIST[1], LIST[4], LIST[3]])
  })
  it('hides rows by value, on more than one column, and brings them back', () => {
    const w = list()
    w.setFilter(T, 1, only('Natal'))
    expect(w.hiddenRows(T)).toEqual([[2, 2], [4, 4]])
    w.setFilter(T, 2, { keep: false, values: [''] })
    expect(w.hiddenRows(T)).toEqual([[2, 4]])
    expect(w.visibleRows(T, 0, 6)).toEqual([0, 1, 5, 6])
    w.setFilter(T, 1, null); w.setFilter(T, 2, null)
    expect(w.hiddenRows(T)).toEqual([])
    expect(() => w.setFilter(T, 7, only('x'))).toThrow(/outside the table/)
  })
  it('lists the values of a column, blanks last', () => {
    const w = list()
    expect(w.columnValues(T, 1, '', 10)).toEqual({ total: 3, values: [{ key: 'Natal', cell: { v: 'Natal' }, count: 2 }, { key: 'recife', cell: { v: 'recife' }, count: 1 }, { key: 'Recife', cell: { v: 'Recife' }, count: 1 }] })
    expect(w.columnValues(T, 2, '', 10).values.map(x => x.key)).toEqual(['50', '800', '1200', ''])
    expect(w.columnValues(T, 1, 'REC', 1)).toMatchObject({ total: 2, values: [{ count: 1 }] })
  })
  it('adds up a selection, without hidden rows', () => {
    const w = list()
    expect(w.stats(T, w.range(T, 'A1:C9'))).toEqual({ count: 14, numbers: 3, sum: 2050, min: 50, max: 1200 })
    w.setFilter(T, 1, only('Natal'))
    expect(w.stats(T, w.range(T, 'C2:C5'))).toMatchObject({ count: 1, sum: 800 })
    expect(w.stats(T, w.range(T, 'H1:J9'))).toEqual({ count: 0, numbers: 0 })
  })
  it('keeps the format of a selection when it has only one, and does not add up dates', () => {
    const w = make([[1, '2026-01-31'], [2, '2026-02-01'], ['=1/0', null]])
    w.format(T, 'A1:A2', { numFmt: '0.00' })
    expect(w.stats(T, w.range(T, 'A1:A3'))).toEqual({ count: 3, numbers: 2, sum: 3, min: 1, max: 2, numFmt: '0.00' })
    const dates = w.stats(T, w.range(T, 'B1:B2'))
    expect(dates).toMatchObject({ min: 46053, max: 46054, numFmt: 'yyyy-mm-dd' }); expect(dates.sum).toBeUndefined()
    expect(w.stats(T, w.range(T, 'A1:B2')).numFmt).toBeUndefined()
  })
  it('moves with inserted and deleted rows and columns', () => {
    const w = list()
    w.setFilter(T, 1, only('Natal'))
    w.insert(T, 'rows', 0, 2); w.insert(T, 'columns', 1, 1); w.insert(T, 'rows', 4, 1)
    expect(table(w)).toEqual({ r1: 2, c1: 0, r2: 7, c2: 3, filters: { 2: only('Natal') } })
    w.remove(T, 'columns', 2, 1); w.remove(T, 'rows', 0, 2)
    expect(table(w)).toEqual({ r1: 0, c1: 0, r2: 5, c2: 2, filters: {} })
    w.remove(T, 'rows', 0, 1)
    expect(table(w)).toBeUndefined()
  })
  it('takes in a row typed right below, but not a total', () => {
    const w = list()
    const type = (start: string, value: Raw) => { w.setCells(T, start, [[value]]); w.growTable(T, w.range(T, start)) }
    type('A6', 'Eva'); type('B7', 'Lima'); expect(table(w)?.r2).toBe(6)
    type('A8', 'Total'); type('C8', 10); type('A10', 'Far'); type('F8', 'Beside')
    expect(table(w)?.r2).toBe(6)
  })
  /** Sections with no headers of their own, totals, and a row worked out from the others. */
  const sections = () => {
    const w = make([
      ['Summary'], [], ['Item', '2027-01-01', '2027-02-01'],
      ['INCOME'], ['Salary', 500, 50], ['Extra', 100, 10], ['Other', '=1000-B5-B6', '=100-C5-C6'], ['Total income', '=SUM(B5:B7)', '=SUM(C5:C7)'], [],
      ['BANKS'], ['Zeta', 30, 1], ['Alfa', 10, 2], ['Beta', 20, 3], ['Others', '=70-SUM(B11:B13)', '=9-SUM(C11:C13)'], ['Total banks', '=SUM(B11:B14)', '=SUM(C11:C14)']])
    for (const r of ['A4:C4', 'A8:C8', 'A10:C10', 'A15:C15']) w.format(T, r, { bold: true })
    return w
  }
  it('takes the title of a section as its header when the records come right below', () => {
    const w = sections()
    for (const at of ['A10', 'A12', 'C14', 'B15', 'B10']) expect(w.detectTable(T, w.range(T, at)), at).toEqual({ r1: 9, c1: 0, r2: 13, c2: 2 })
    expect(w.detectTable(T, w.range(T, 'A5'))).toEqual({ r1: 2, c1: 0, r2: 6, c2: 2 })
    // Only the records selected, or whole columns with blank rows at the end.
    expect(w.detectTable(T, w.range(T, 'A11:C14'))).toEqual({ r1: 9, c1: 0, r2: 13, c2: 2 })
    expect(w.detectTable(T, { r1: 9, c1: 0, r2: 90, c2: 9 })).toEqual({ r1: 9, c1: 0, r2: 14, c2: 2 })
  })
  it('does not join two lists from the blank row or column between them', () => {
    const w = sections()
    expect(w.detectTable(T, w.range(T, 'B9'))).toEqual({ r1: 2, c1: 0, r2: 6, c2: 2 })
    const side = make([['A', 'B', null, 'C', 'D'], ['x', 1, null, 'y', 2]])
    expect(side.detectTable(T, side.range(T, 'C1'))).toEqual({ r1: 0, c1: 0, r2: 1, c2: 1 })
    expect(() => w.detectTable(T, w.range(T, 'A30'))).toThrow(/No list/)
    const bare = make([[1, 2], [3, 4]]); expect(() => bare.detectTable(T, bare.range(T, 'A1'))).toThrow(/No list/)
  })
  it('sorts only the records, between titles and totals', () => {
    const w = sections()
    w.setTable(T, w.range(T, 'A3:C15')); w.sortTable(T, 1, false)
    expect(vals(w, 'A3:B15')).toEqual([['Item', 46388], ['INCOME', null], ['Extra', 100], ['Salary', 500], ['Other', 400], ['Total income', 1000], [null, null], ['BANKS', null], ['Alfa', 10], ['Beta', 20], ['Zeta', 30], ['Others', 10], ['Total banks', 70]])
    expect(forms(w, 'B7:B8')).toEqual([['=1000-B5-B6'], ['=SUM(B5:B7)']])
    expect(w.view(T, w.range(T, 'A10'))[0][0].s).toEqual({ bold: true })
  })
  it('sorts formulas that the whole column repeats, and records with only a name', () => {
    const w = make([['Name', 'Value', 'Share', 'Sum'], ['c', 3, '=B2/SUM(B$2:B$5)', '=SUM(B$2:B2)'], ['Total Energies'], ['a', 1, '=B4/SUM(B$2:B$5)', '=SUM(B$2:B4)'], ['b', 4, '=B5/SUM(B$2:B$5)', '=SUM(B$2:B5)']])
    w.setTable(T, w.range(T, 'A1:D5')); w.sortTable(T, 0, false)
    expect(vals(w, 'A2:C5')).toEqual([['a', 1, .125], ['b', 4, .5], ['c', 3, .375], ['Total Energies', null, null]])
  })
  it('holds several tables, each with its own filters and order', () => {
    const w = make([['A', 'B', null, 'C'], ['x', 1, null, 3], ['y', 2, null, 1], [], ['D', 'E'], ['p', 2], ['q', 1]])
    for (const x of ['A5:B7', 'A1:B3', 'D1:D3']) w.setTable(T, w.range(T, x))
    const at = () => w.tabInfo()[0].tables?.map(x => [x.r1, x.c1, x.r2, x.c2])
    expect(at()).toEqual([[0, 0, 2, 1], [0, 3, 2, 3], [4, 0, 6, 1]])
    expect(() => w.sortTable(T, 1, false)).toThrow(/more than one table/); expect(() => w.sortTable(T, 1, false, 3)).toThrow(/outside/)
    w.sortTable(T, 1, false, 5); expect(vals(w, 'A1:B7')).toEqual([['A', 'B'], ['x', 1], ['y', 2], [null, null], ['D', 'E'], ['q', 1], ['p', 2]])
    w.setFilter(T, 0, only('x'), 0); w.setFilter(T, 0, only('p'), 4); w.setFilter(T, 3, only('1'))
    expect(w.hiddenRows(T)).toEqual([[1, 2], [5, 5]])
    w.setTable(T, w.range(T, 'A1:B2')); expect(at()).toEqual([[0, 0, 1, 1], [0, 3, 2, 3], [4, 0, 6, 1]]); expect(table(w)?.filters).toEqual({ 0: only('x') })
    w.insert(T, 'rows', 3, 1); expect(at()?.[2]).toEqual([5, 0, 7, 1])
    w.removeTable(T, w.range(T, 'A6')); expect(at()).toHaveLength(2); expect(() => w.removeTable(T, w.range(T, 'A6'))).toThrow(/no table/)
    w.removeTable(T, null); expect(at()).toBeUndefined()
  })
  it('takes in a column typed right beside it, and more rows and columns pasted, but not another table', () => {
    const w = list()
    const put = (start: string, rows: Raw[][]) => { w.setCells(T, start, rows); const { r1, c1 } = w.range(T, start); w.growTable(T, { r1, c1, r2: r1 + rows.length - 1, c2: c1 + rows[0].length - 1 }) }
    put('D1', [['Age']]); expect(table(w)).toMatchObject({ r2: 4, c2: 3 })
    put('A6', [['Eva', 'Natal', 5, 30, 'new'], ['Leo', 'Natal', 6, 31, 'new']]); expect(table(w)).toMatchObject({ r2: 6, c2: 3 })
    put('E1', [['Note']]); expect(table(w)?.c2).toBe(3)
    put('A8', [['Lia', '=UPPER(B7)', '=C7*2', 1]]); expect(table(w)?.r2).toBe(7)
    put('C9', [['=SUM(C2:C8)']]); expect(table(w)?.r2).toBe(7)
    w.setCells(T, 'G1', [['X'], ['z']]); w.setTable(T, w.range(T, 'G1:G2')); w.growTable(T, w.range(T, 'F1:G1')); expect(w.tabInfo()[0].tables).toHaveLength(2)
  })
  it('opens workbooks saved with one table per tab', () => {
    const { tabs: [{ tables, ...tab }], styles } = list().snapshot()
    expect(new Workbook({ styles, tabs: [{ ...tab, table: tables![0] }] }).tabInfo()[0].tables).toEqual(tables)
  })
  it('survives a snapshot, and old snapshots have none', () => {
    const w = list()
    w.setFilter(T, 1, only('Natal'))
    const again = new Workbook(JSON.parse(JSON.stringify(w.snapshot())))
    expect(again.tabInfo()).toEqual(w.tabInfo()); expect(again.hiddenRows(T)).toEqual([[2, 2], [4, 4]])
    expect(table(new Workbook(Workbook.empty()))).toBeUndefined()
  })
})
