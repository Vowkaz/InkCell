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
      table: (...range) => call('table', name, ...range),
      filter: (column, values) => call('filter', name, column, values ?? null),
      format: (range, style) => call('format', name, range, style),
      width: (columns, px) => call('width', name, columns, px),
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
  s.table(range)                      makes a list the table of the tab, with its headers in the first row of the range. The app shows sort and filter buttons, a header and stripes, so do not colour those. One table per tab; a new range replaces it. s.table(null) removes it and keeps the cells
  s.table()                           { range, filters: { B: number of rows it hides } } or null
  s.filter("B", ["Paid", "Late"])     shows only the table rows with these values in that column, given as s.get returns them, "" for empty; null removes the filter. Hidden rows keep their data and still count in formulas
  s.format(range, { bold, italic, wrap, color: "#rrggbb", bg: "#rrggbb", align: "left" | "center" | "right", numFmt: Excel code })   null removes a property
  s.width("B:D", pixels)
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
