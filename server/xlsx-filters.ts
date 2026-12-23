import { createRequire } from 'node:module'

/*
 * exceljs writes the arrows of a filter but not what it filters, and drops that when it reads a file.
 * It also reads every row height as if a person had set it.
 * This fills the gaps where it builds and reads those parts of the XML. It has no other way in, and its last release is from 2023.
 */
/** `rule` is set on reading when the column filters by something, known here or not. */
export interface FilterColumn { colId: string; filterButton?: boolean; filters?: { val: string }[]; blank?: boolean; rule?: boolean }
/** What `worksheet.autoFilter` holds after reading a file, and what it takes to write one with values. */
export interface AutoFilter { ref: string; columns: FilterColumn[] }

/* eslint-disable @typescript-eslint/no-explicit-any */
type Xform = { prototype: Record<string, any> }
const load = createRequire(import.meta.url)
const Column: Xform = load('exceljs/lib/xlsx/xform/table/filter-column-xform.js')
const TableXform: Xform = load('exceljs/lib/xlsx/xform/table/table-xform.js')
const Row: Xform = load('exceljs/lib/xlsx/xform/sheet/row-xform.js')
const Sheet: Xform = load('exceljs/lib/xlsx/xform/sheet/auto-filter-xform.js')

function writeColumn(xml: any, { colId, filterButton, filters = [], blank }: FilterColumn) {
  xml.openNode('filterColumn', { colId, hiddenButton: filterButton === false ? '1' : '0' })
  xml.openNode('filters', { blank: blank ? '1' : undefined })
  for (const { val } of filters) xml.leafNode('filter', { val })
  xml.closeNode()
  xml.closeNode()
}

const renderColumn = Column.prototype.render
Column.prototype.render = function (xml: any, model: FilterColumn) {
  if (!model.filters && !model.blank) return renderColumn.call(this, xml, model)
  writeColumn(xml, model)
  return true
}
const openColumn = Column.prototype.parseOpen
Column.prototype.parseOpen = function (node: any) {
  if (node.name !== 'filterColumn') this.model.rule = true
  // Rules such as "top 10" have no reader, and an unknown one would make the whole file fail.
  if (!this.parser && node.name !== 'filterColumn' && !this.map[node.name]) return true
  const done = openColumn.call(this, node)
  if (node.name === 'filterColumn') this.model.colId = node.attributes.colId
  if (node.name === 'filters') this.model.blank = node.attributes.blank === '1'
  return done
}
const closeColumn = Column.prototype.parseClose
Column.prototype.parseClose = function (name: string) {
  const more = closeColumn.call(this, name)
  // One reader serves every column, so it must not keep the values of the last one.
  if (name === 'filterColumn') { this.model.filters = this.map.filters.model; this.map.filters.model = undefined }
  return more
}

const closeTable = TableXform.prototype.parseClose
TableXform.prototype.parseClose = function (name: string) {
  // exceljs copies the arrows by position and fails when a column is missing, so it gets them after.
  const read = this.map.autoFilter.model
  if (name === 'table' && !this.parser && read) this.map.autoFilter.model = { ...read, columns: [] }
  const more = closeTable.call(this, name)
  if (name === 'table' && !more && read) this.model.filterColumns = read.columns
  return more
}

const renderSheet = Sheet.prototype.render
Sheet.prototype.render = function (xml: any, model: any) {
  if (!model?.columns) return renderSheet.call(this, xml, model)
  xml.openNode('autoFilter', { ref: model.ref })
  for (const c of model.columns) writeColumn(xml, c)
  xml.closeNode()
}
Sheet.prototype.parseOpen = function (node: any) {
  const { name, attributes: a } = node
  if (name === 'autoFilter') this.model = { ref: a.ref, columns: [] }
  else if (name === 'filterColumn') this.model.columns.push({ colId: a.colId, rule: true })
  else if (name === 'filters') Object.assign(this.model.columns.at(-1), { blank: a.blank === '1', filters: [] })
  else if (name === 'filter') this.model.columns.at(-1)?.filters?.push({ val: a.val })
  return true
}
Sheet.prototype.parseClose = (name: string) => name !== 'autoFilter'

// Excel also stores heights it worked out by itself. Only those a person set count, and exceljs does not tell them apart.
const openRow = Row.prototype.parseOpen
Row.prototype.parseOpen = function (node: any) {
  const own = !this.parser && node.name === 'row'
  const done = openRow.call(this, node)
  if (own && !/^(1|true)$/.test(node.attributes.customHeight ?? '')) delete this.model.height
  return done
}
