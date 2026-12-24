/** Runs inside the sandbox before the script. `__host` is the only door to the workbook. */
export const PRELUDE = `
const { sheet, tabs, addTab, calc, find, log, reply, documents } = (() => {
  const host = globalThis.__host
  delete globalThis.__host
  const call = (name, ...args) => {
    const r = JSON.parse(host(name, JSON.stringify(args)))
    if ('error' in r) throw new Error(r.error)
    return r.value
  }
  const grid = v => (Array.isArray(v) ? (Array.isArray(v[0]) ? v : [v]) : [[v]])
  const sheet = first => {
    let name = call('open', first)
    return {
      get name() { return name },
      get rows() { return call('size', name).rows },
      get cols() { return call('size', name).cols },
      get: range => call('get', name, range),
      formulas: range => call('formulas', name, range),
      set: (start, values) => call('set', name, start, grid(values)),
      fill: (source, target, options = {}) => call('fill', name, source, target, !!options.valuesOnly, options.sheet ?? name),
      clear: (range, options = {}) => call('clear', name, range, !!options.formats),
      sort: (range, by) => call('sort', name, range, [].concat(by).map(k => (typeof k === 'string' ? { column: k } : k))),
      tables: () => call('tables', name),
      table: range => call('table', name, range),
      removeTable: range => call('untable', name, range ?? null),
      filter: (column, values, cell) => call('filter', name, column, values ?? null, cell ?? null),
      charts: () => call('charts', name),
      chart: options => call('chart', name, options),
      editChart: (id, changes) => call('editChart', name, id, changes),
      removeChart: id => call('removeChart', name, id),
      format: (range, style) => call('format', name, range, style),
      width: (columns, px) => call('width', name, columns, px),
      height: (rows, px) => call('height', name, typeof rows === 'number' ? String(rows) : rows, px),
      insertRows: (before, count = 1) => call('insert', name, 'rows', before, count),
      deleteRows: (first, count = 1) => call('remove', name, 'rows', first, count),
      insertColumns: (before, count = 1) => call('insert', name, 'columns', before, count),
      deleteColumns: (first, count = 1) => call('remove', name, 'columns', first, count),
      rename: to => { call('rename', name, to); name = to },
      delete: () => call('drop', name),
    }
  }
  return {
    sheet,
    tabs: () => call('tabs'),
    addTab: name => { call('addTab', name); return sheet(name) },
    calc: (formula, tab) => call('calc', formula, tab ?? null),
    find: (text, tab) => call('find', text, tab ?? null),
    log: (...values) => call('log', values.map(v => (typeof v === 'string' ? v : JSON.stringify(v) ?? String(v))).join(' ')),
    reply: text => call('reply', String(text)),
    documents: call('documents'),
  }
})()
const console = { log, warn: log, error: log }
`

export const API_DOC = `sheet(name) opens a tab:
  s.rows, s.cols                      used size
  s.get(range)                        values, always a 2D array; empty is null, dates are "YYYY-MM-DD"
  s.formulas(range)                   2D array of formulas, null where there is none
  s.set(start, values)                write one value, one row [a, b] or a block [[a, b], [c, d]] from the top-left cell; null clears
  s.fill(source, target, options?)    copy like copy and paste, repeating the source; relative references adjust. { valuesOnly: true } pastes results, { sheet: "Other" } targets another tab
  s.clear(range, { formats: true }?)
  s.sort(range, [{ column: "B", descending: true }])   leave the header out of the range
  s.table(range)                      makes a list a table, with its headers in the first row of the range. The app shows sort and filter buttons, a header and stripes, so do not colour those. A tab can have several tables that do not overlap; a new one replaces those it overlaps
  s.tables()                          [{ range, filters: { B: number of rows it hides } }]
  s.removeTable(range?)               the tables that the range touches, or all of them, become plain cells again
  s.filter("B", ["Paid", "Late"], cell?)     shows only the table rows with these values in that column, given as s.get returns them, "" for empty; null removes the filter. When several tables have the column, give a cell of the one you mean, such as "B10". Hidden rows keep their data and still count in formulas
  s.charts()                          [{ id, type, title, covers: "F2:L18", series: [{ name, categories, values }], ranges }], where each part is a range such as "Data!B2:B13"
  s.chart({ type, title, categories, series: [{ name, values }] })         makes a chart on this tab and returns its id
      type: "columns" | "bars" | "lines" | "area" | "pie" (bars are horizontal; a pie takes one series)
      categories: range of the labels, such as "A2:A13", without the header
      series: values is one column or one row of numbers, such as "B2:B13", without the header or totals. name is the cell of the header with its tab, "Data!B1", or plain text
      optional: stacked: true | "percent"; labels: true | "percent" (pie); legend: "bottom" | "right" | "top" | "left" | false; categoryTitle and valueTitle for the axes; colors: ["#rrggbb", null], one for each series, or for each slice of a pie; at: "F2", width: 560, height: 320 (pixels). Without at, it goes to a free place right of the data
      ranges of another tab take its name: "Data!B2:B13", "'My data'!B2:B13"
  s.editChart(id, { title: "Sales" })  changes only what is given, with the same options. series is the whole new list: those with the same values keep their looks. A new type keeps titles, series and colors
  s.editChart(id, { ranges: { "Data!B2:B13": "Data!B2:B14" } })            makes a chart read other cells: each old range, exactly as in s.charts(), and its new one. Charts already follow rows, columns and tabs that move, and tables that grow
  s.removeChart(id)
  s.format(range, { bold, italic, wrap, color: "#rrggbb", bg: "#rrggbb", align: "left" | "center" | "right", numFmt: Excel code })   null removes a property
  s.width("B:D", pixels)
  s.height("2:5", pixels)              the standard is 28; wrapped text shows more lines only in a taller row, about 20 per line plus 8
  s.insertRows(beforeRow, count), s.deleteRows(firstRow, count)            rows are 1-based numbers
  s.insertColumns("C", count), s.deleteColumns("C", count)
  s.rename(name), s.delete()
tabs()                  [{ name, rows, cols }]
addTab(name)            adds a tab and returns it like sheet(name)
calc("=SUM(B:B)", tab)  evaluates a formula without writing it
find(text, tab?)        [{ tab, cell, value }], up to 100
log(...values)          shows you values when the result is checked
reply(text)             only for requests that change nothing
documents               array with what was read from the PDFs of the request, as in <documents>; empty when there are none
Ranges are A1 text without the tab name: "B2", "B2:D20", "B:D", "3:5".`
