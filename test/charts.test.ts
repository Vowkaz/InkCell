import { readFileSync } from 'node:fs'
import ExcelJS from 'exceljs'
import { expect, it } from 'vitest'
import { exportXlsx, importXlsx } from '../server/files.ts'
import { chartName, readRef, writeRef } from '../server/chart-xml.ts'
import { Workbook } from '../server/workbook.ts'
import { AXES, bars, DATA, fileWith, frame, num, partsOf, ser, SIMPLE, space, str, two } from './chart-files.ts'

const chartXml = async (file: Buffer) => Object.values(await partsOf(file, /^xl\/charts\/chart(Ex)?\d+\.xml$/))
const plain = (xml: string) => xml.replace(/<\?xml[^>]*\?>\s*/, '')

it('reads and writes the ranges of charts', () => {
  const tabs = ["Joe's data", 'Vendas', 'A1', 'Água 2']
  const same = (text: string) => writeRef(readRef(text, tabs)!)
  for (const f of ["'Joe''s data'!$A$1:$B$3", 'Vendas!$C$4', '(Vendas!$A$1:$A$3,Vendas!$C$1:$C$3)', 'Vendas!$A:$B', 'Vendas!$2:$2', "'A1'!$A$1", "'Água 2'!$A$1"]) expect(same(f)).toBe(f)
  expect(same("'vendas'!a1:b2")).toBe('Vendas!$A$1:$B$2')
  for (const f of ['#REF!', '[1]Vendas!$A$1', 'Gone!$A$1', "(Vendas!$A$1,'A1'!$B$1)", 'OFFSET(Vendas!$A$1,0,0)', 'Vendas!$A$0']) expect(readRef(f, tabs)).toBeNull()
})

it('keeps a chart through opening and exporting', async () => {
  const { snapshot, warnings } = await importXlsx(await fileWith())
  expect(warnings).toEqual([])
  const [chart] = snapshot.tabs[0].charts!
  expect(chart).toMatchObject({ id: 1, at: { r: 1, c: 4, dx: 10, dy: 0, w: 374, h: 310 } })
  expect(chart.refs[2]).toEqual({ tab: 'Data', areas: [{ r1: 1, c1: 1, r2: 4, c2: 1 }] })
  expect(chartName(chart)).toBe('Sales')
  const file = await exportXlsx(snapshot)
  expect(plain((await chartXml(file))[0])).toBe(plain(SIMPLE))
  const parts = await partsOf(file)
  const drawing = parts[Object.keys(parts).find(p => p.startsWith('xl/drawings/drawing'))!]
  expect(drawing).toContain('descr="Alt &amp; text"')
  expect(drawing).toMatch(/<xdr:twoCellAnchor editAs="oneCell">.*<xdr:row>16<\/xdr:row><xdr:rowOff>95250</)
  // Every part has a type and every link leads somewhere.
  for (const [path, xml] of Object.entries(parts).filter(([p]) => p.endsWith('.rels') && !p.startsWith('_rels'))) for (const [, target] of xml.matchAll(/Target="\.\.\/([^"]+)"/g)) expect(parts, path).toHaveProperty([`xl/${target}`])
  for (const p of Object.keys(parts).filter(p => /charts|drawings/.test(p) && !p.endsWith('.rels'))) expect(parts['[Content_Types].xml']).toContain(`PartName="/${p}"`)
  // It opens again just the same.
  const again = await importXlsx(file)
  expect(again.snapshot.tabs[0].charts).toMatchObject([{ at: chart.at, refs: chart.refs }])
})

it('changes only ranges and values when the data changes', async () => {
  const { snapshot } = await importXlsx(await fileWith())
  const w = new Workbook(snapshot)
  w.setCells('Data', 'B2', [[99], [null], ['x']])
  const [xml] = await chartXml(await exportXlsx(w.snapshot()))
  expect(plain(xml)).toBe(plain(SIMPLE).replace('<c:pt idx="0"><c:v>10</c:v></c:pt><c:pt idx="1"><c:v>30</c:v></c:pt><c:pt idx="2"><c:v>25</c:v></c:pt>', '<c:pt idx="0"><c:v>99</c:v></c:pt>'))
})

it('exports a workbook without charts as before', async () => {
  const w = new Workbook(Workbook.empty()); w.setCells('Sheet1', 'A1', DATA)
  const parts = Object.keys(await partsOf(await exportXlsx(w.snapshot())))
  expect(parts.filter(p => /drawing|chart/.test(p))).toEqual([])
  expect(w.snapshot()).not.toHaveProperty('nextChart')
})

it('opens a drawing written without a prefix, and other tabs and tables around it', async () => {
  const file = await fileWith({ plainNamespace: true, prepare: (book, sheet) => {
    sheet.addTable({ name: 'T', ref: 'H1', headerRow: true, columns: [{ name: 'x' }], rows: [[1]] })
    sheet.getCell('A9').value = { text: 'link', hyperlink: 'https://example.com' }
    book.addWorksheet("It's 2").getCell('A1').value = 7
  } })
  const { snapshot } = await importXlsx(file)
  expect(snapshot.tabs[0].charts).toHaveLength(1)
  const out = await exportXlsx(snapshot)
  const sheet = (await partsOf(out, /worksheets\/sheet1\.xml$/))['xl/worksheets/sheet1.xml']
  expect(sheet).toMatch(/<drawing [^>]*\/><tableParts/)
  const again = await importXlsx(out)
  expect(again.snapshot.tabs.map(t => [t.name, t.charts?.length ?? 0, t.tables?.length ?? 0])).toEqual([['Data', 1, 1], ["It's 2", 0, 0]])
})

it('follows fixed names and keeps the last values of what it cannot follow', async () => {
  const names = '<definedName name="Sales">Data!$B$2:$B$5</definedName><definedName name="Moving">OFFSET(Data!$C$2,0,0,4,1)</definedName>'
  const xml = bars(ser(0, { tx: str('[2]Other!$A$1', 'Far'), cat: str('Data!$A$2:$A$5', 'jan'), val: num('Book.xlsx!Sales', 1) }) + ser(1, { val: num('Data!Moving', 20, 15) }), { title: `<c:title><c:tx>${str('[2]Other!$B$1', 'Old title')}</c:tx></c:title>` })
  const { snapshot, warnings } = await importXlsx(await fileWith({ charts: [xml], names }))
  expect(warnings).toEqual(['Charts in "Data" that keep their last values, because their data comes from another file or a name that moves: 1.'])
  const [chart] = snapshot.tabs[0].charts!
  expect(chart.refs.map(writeRef)).toEqual(['Data!$A$2:$A$5', 'Data!$B$2:$B$5'])
  expect(chartName(chart)).toBe('Old title')
  const [out] = await chartXml(await exportXlsx(snapshot))
  expect(out).toContain('<c:tx><c:v>Far</c:v></c:tx>')
  expect(out).toMatch(/<c:val><c:numLit><c:formatCode>General<\/c:formatCode><c:ptCount val="2"\/><c:pt idx="0"><c:v>20/)
  expect(out).not.toMatch(/Moving|\[2\]/)
})

it('makes a pivot chart a normal one', async () => {
  const xml = SIMPLE.replace('<c:chart>', '<c:pivotSource><c:name>[a.xlsx]Data!Pivot</c:name><c:fmtId val="0"/></c:pivotSource><c:chart>').replace('<c:plotArea>', '<c:pivotFmts><c:pivotFmt><c:idx val="0"/></c:pivotFmt></c:pivotFmts><c:plotArea>')
  const { snapshot, warnings } = await importXlsx(await fileWith({ charts: [xml] }))
  expect(warnings.join()).toMatch(/^Pivot charts in "Data" that became normal charts.*: 1\.$/)
  expect(plain((await chartXml(await exportXlsx(snapshot)))[0])).toBe(plain(SIMPLE))
})

it('takes a chart out of a group, at its own place', async () => {
  const inner = frame('rId1').replace('<a:off x="0" y="0"/><a:ext cx="0" cy="0"/>', '<a:off x="500" y="0"/><a:ext cx="500" cy="1000"/>')
  const group = `<xdr:grpSp><xdr:nvGrpSpPr/><xdr:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1000" cy="1000"/><a:chOff x="0" y="0"/><a:chExt cx="1000" cy="1000"/></a:xfrm></xdr:grpSpPr>${inner}<xdr:sp/></xdr:grpSp>`
  const { snapshot, warnings } = await importXlsx(await fileWith({ anchors: two(group) }))
  expect(warnings).toEqual(['Shapes and text boxes were left out.', 'Charts in "Data" taken out of a group of shapes: 1.'])
  expect(snapshot.tabs[0].charts![0].at).toEqual({ r: 1, c: 7, dx: 5, dy: 0, w: 187, h: 310 })
})

const EX = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cx:chartSpace xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:cx="http://schemas.microsoft.com/office/drawing/2014/chartex"><cx:chartData><cx:data id="0"><cx:strDim type="cat"><cx:f>_xlchart.v1.0</cx:f><cx:lvl ptCount="4"><cx:pt idx="0">old</cx:pt></cx:lvl></cx:strDim><cx:numDim type="val"><cx:f>_xlchart.v1.1</cx:f><cx:lvl ptCount="4" formatCode="General"><cx:pt idx="0">1</cx:pt></cx:lvl></cx:numDim></cx:data></cx:chartData><cx:chart><cx:plotArea><cx:plotAreaRegion><cx:series layoutId="waterfall"><cx:dataId val="0"/></cx:series></cx:plotAreaRegion></cx:plotArea></cx:chart></cx:chartSpace>'
it('keeps newer kinds of charts, with their stand-in', async () => {
  const cx = 'http://schemas.microsoft.com/office/drawing/2015/9/8/chartex'
  const modern = `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice xmlns:cx1="${cx}" Requires="cx1">${frame('rId1').replace(/<c:chart [^>]*>/, '<cx:chart xmlns:cx="http://schemas.microsoft.com/office/drawing/2014/chartex" r:id="rId1"/>')}</mc:Choice><mc:Fallback><xdr:sp macro=""/></mc:Fallback></mc:AlternateContent>`
  const file = await fileWith({ charts: [EX], anchors: two(modern), mime: 'application/vnd.ms-office.chartex+xml', relType: 'http://schemas.microsoft.com/office/2014/relationships/chartEx',
    names: '<definedName name="_xlchart.v1.0" hidden="1">Data!$A$2:$A$5</definedName><definedName name="_xlchart.v1.1" hidden="1">Data!$B$2:$B$5</definedName>' })
  const { snapshot, warnings } = await importXlsx(file)
  expect(warnings).toEqual([])
  const out = await exportXlsx(snapshot)
  const [xml] = await chartXml(out)
  expect(xml).toContain('<cx:f>Data!$A$2:$A$5</cx:f><cx:lvl ptCount="4"><cx:pt idx="0">jan</cx:pt>')
  const all = await partsOf(out)
  expect(Object.values(all).join()).toMatch(/Requires="cx1".*<mc:Fallback><xdr:sp/s)
  expect(all['[Content_Types].xml']).toContain('application/vnd.ms-office.chartex+xml')
  expect((await importXlsx(out)).snapshot.tabs[0].charts).toHaveLength(1)
})

it('keeps the files a chart needs, and drops what points outside', async () => {
  const xml = SIMPLE.replace('</c:chartSpace>', '<c:externalData r:id="rId3"><c:autoUpdate val="0"/></c:externalData><c:userShapes r:id="rId2"/></c:chartSpace>')
  const rel = (id: string, type: string, target: string, more = '') => `<Relationship Id="${id}" Type="${type}" Target="${target}"${more}/>`
  const base = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const shapes = '<c:userShapes xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"/>'
  const { snapshot } = await importXlsx(await fileWith({ charts: [xml],
    chartRels: rel('rId1', 'http://schemas.microsoft.com/office/2011/relationships/chartStyle', 'style1.xml') + rel('rId2', `${base}/chartUserShapes`, '../drawings/drawing7.xml') + rel('rId3', `${base}/oleObject`, 'file:///C:/x.xlsx', ' TargetMode="External"'),
    files: { 'xl/charts/style1.xml': { mime: 'application/vnd.ms-office.chartstyle+xml', data: '<cs:chartStyle xmlns:cs="http://schemas.microsoft.com/office/drawing/2012/chartStyle" id="201"/>' }, 'xl/drawings/drawing7.xml': { mime: 'application/vnd.openxmlformats-officedocument.drawingml.chartshapes+xml', data: shapes } } }))
  const out = await partsOf(await exportXlsx(snapshot))
  const all = Object.values(out).join('\n')
  expect(all).toContain('id="201"'); expect(all).toContain(shapes); expect(all).toContain('<c:userShapes r:id="rId2"/>')
  expect(all).not.toMatch(/externalData|C:\/x/)
  expect(out['[Content_Types].xml']).toMatch(/style\d+\.xml" ContentType="application\/vnd\.ms-office\.chartstyle\+xml"/)
})

it('leaves out only the chart it cannot read', async () => {
  for (const bad of ['<c:chartSpace', '<!DOCTYPE x [<!ENTITY a "b">]><c:chartSpace xmlns:c="x"/>', space(`<c:barChart/>${AXES}`)]) {
    const { snapshot, warnings } = await importXlsx(await fileWith({ charts: [bad, SIMPLE] }))
    expect(snapshot.tabs[0].charts).toHaveLength(1)
    expect(warnings).toEqual(['Charts in "Data" that could not be read and were left out: 1.'])
  }
  const { snapshot, warnings } = await importXlsx(await fileWith({ charts: [SIMPLE.replace('Sales', 'x'.repeat(2.1 * 1024 * 1024)), SIMPLE] }))
  expect(snapshot.tabs[0].charts).toHaveLength(1)
  expect(warnings).toEqual(['Charts in "Data" over the limit, which were left out: 1.'])
})

it('tells which chart shows what was hidden', async () => {
  const prepare = (_: ExcelJS.Workbook, s: ExcelJS.Worksheet) => { s.getColumn(3).hidden = true; s.getColumn(3).width = 12 }
  expect((await importXlsx(await fileWith({ prepare }))).warnings).toEqual(['The chart "Sales" in "Data" now also shows rows or columns that were hidden.'])
  expect((await importXlsx(await fileWith({ prepare, charts: [SIMPLE.replace('plotVisOnly val="1"', 'plotVisOnly val="0"')] }))).warnings).toEqual([])
})

it('says that images and shapes are left out', async () => {
  const { warnings } = await importXlsx(await fileWith({ charts: [], anchors: two('<xdr:pic/>') + two('<xdr:sp/>') }))
  expect(warnings).toEqual(['Images were left out.', 'Shapes and text boxes were left out.'])
})

it('keeps the charts and the colours of a LibreOffice file', async () => {
  const { snapshot, warnings } = await importXlsx(readFileSync(new URL('./files/libreoffice-charts.xlsx', import.meta.url)))
  expect(warnings).toEqual([])
  const charts = snapshot.tabs[0].charts!
  expect(charts.map(chartName)).toEqual(['Título & <0>', 'Título & <1>', 'Título & <2>'])
  for (const c of charts) { expect(Math.abs(c.at.w - 416)).toBeLessThan(25); expect(Math.abs(c.at.h - 265)).toBeLessThan(6) }
  const out = await exportXlsx(snapshot)
  expect(await chartXml(out)).toHaveLength(3)
  expect((await partsOf(out))['xl/theme/theme1.xml']).toBe(snapshot.theme)
  expect((await importXlsx(out)).snapshot.tabs[0].charts!.map(c => c.refs)).toEqual(charts.map(c => c.refs))
})
