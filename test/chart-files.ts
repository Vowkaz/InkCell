import ExcelJS from 'exceljs'
import JSZip from 'jszip'

/** Builds .xlsx files with charts, written the way other programs write them. */
const C = 'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const XDR = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing'

export const num = (f: string, ...v: number[]) => `<c:numRef><c:f>${f}</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${v.length}"/>${v.map((x, i) => `<c:pt idx="${i}"><c:v>${x}</c:v></c:pt>`).join('')}</c:numCache></c:numRef>`
export const str = (f: string, ...v: string[]) => `<c:strRef><c:f>${f}</c:f><c:strCache><c:ptCount val="${v.length}"/>${v.map((x, i) => `<c:pt idx="${i}"><c:v>${x}</c:v></c:pt>`).join('')}</c:strCache></c:strRef>`
export const ser = (i: number, { tx, cat, val, extra = '', after = '' }: { tx?: string; cat?: string; val: string; extra?: string; after?: string }) => `<c:ser><c:idx val="${i}"/><c:order val="${i}"/>${tx ? `<c:tx>${tx}</c:tx>` : ''}${extra}${cat ? `<c:cat>${cat}</c:cat>` : ''}<c:val>${val}</c:val>${after}</c:ser>`
export const AXES = '<c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:crossAx val="1"/></c:valAx>'
export const space = (plot: string, { title = '', before = '', after = '<c:plotVisOnly val="1"/>', tail = '' } = {}) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<c:chartSpace ${C}>${before}<c:chart>${title}<c:autoTitleDeleted val="0"/><c:plotArea><c:layout/>${plot}</c:plotArea><c:legend><c:legendPos val="r"/></c:legend>${after}</c:chart>${tail}</c:chartSpace>`
export const titled = (text: string) => `<c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></c:rich></c:tx></c:title>`
export const bars = (series: string, options?: Parameters<typeof space>[1]) => space(`<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>${series}<c:gapWidth val="150"/><c:axId val="1"/><c:axId val="2"/></c:barChart>${AXES}`, options)

/** Months in A, two series in B and C, with headers in row 1. */
export const DATA = [['Month', 'North', 'South'], ['jan', 10, 20], ['feb', 30, 15], ['mar', 25, 40], ['apr', 50, 35]]
export const SIMPLE = bars(ser(0, { tx: str('Data!$B$1', 'North'), cat: str('Data!$A$2:$A$5', 'jan', 'feb', 'mar', 'apr'), val: num('Data!$B$2:$B$5', 10, 30, 25, 50) })
  + ser(1, { tx: str('Data!$C$1', 'South'), cat: str('Data!$A$2:$A$5', 'jan', 'feb', 'mar', 'apr'), val: num('Data!$C$2:$C$5', 20, 15, 40, 35) }), { title: titled('Sales') })

export const frame = (id: string, p = 'xdr:') => `<${p}graphicFrame macro=""><${p}nvGraphicFramePr><${p}cNvPr id="2" name="Chart 1" descr="Alt &amp; text"/><${p}cNvGraphicFramePr/></${p}nvGraphicFramePr><${p}xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></${p}xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${id}"/></a:graphicData></a:graphic></${p}graphicFrame>`
export const two = (content: string, p = 'xdr:') => `<${p}twoCellAnchor editAs="oneCell"><${p}from><${p}col>4</${p}col><${p}colOff>95250</${p}colOff><${p}row>1</${p}row><${p}rowOff>0</${p}rowOff></${p}from><${p}to><${p}col>10</${p}col><${p}colOff>0</${p}colOff><${p}row>16</${p}row><${p}rowOff>95250</${p}rowOff></${p}to>${content}<${p}clientData/></${p}twoCellAnchor>`

export interface Made {
  rows?: (string | number | boolean | null | object)[][]
  tab?: string
  charts?: string[]
  /** The anchors of the drawing. By default, one for each chart. */
  anchors?: string
  plainNamespace?: boolean
  names?: string
  /** More files, by path, with their type of content. */
  files?: Record<string, { mime: string; data: string }>
  chartRels?: string
  prepare?: (book: ExcelJS.Workbook, sheet: ExcelJS.Worksheet) => void
  mime?: string
  relType?: string
}

export async function fileWith({ rows = DATA, tab = 'Data', charts = [SIMPLE], anchors, plainNamespace, names, files = {}, chartRels, prepare, mime = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml', relType = `${REL}/chart` }: Made = {}): Promise<Buffer> {
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet(tab)
  rows.forEach(r => sheet.addRow(r))
  prepare?.(book, sheet)
  const zip = await JSZip.loadAsync(await book.xlsx.writeBuffer())
  const p = plainNamespace ? '' : 'xdr:'
  zip.file('xl/drawings/drawing1.xml', `<${p}wsDr xmlns${plainNamespace ? '' : ':xdr'}="${XDR}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${REL}">${anchors ?? charts.map((_, i) => two(frame(`rId${i + 1}`, p), p)).join('')}</${p}wsDr>`)
  zip.file('xl/drawings/_rels/drawing1.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${charts.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${relType}" Target="../charts/chart${i + 1}.xml"/>`).join('')}</Relationships>`)
  charts.forEach((xml, i) => zip.file(`xl/charts/chart${i + 1}.xml`, xml))
  if (chartRels) zip.file('xl/charts/_rels/chart1.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${chartRels}</Relationships>`)
  for (const [path, f] of Object.entries(files)) zip.file(path, f.data)
  const edit = async (path: string, change: (xml: string) => string) => zip.file(path, change(await zip.file(path)!.async('string')))
  const old = await zip.file('xl/worksheets/_rels/sheet1.xml.rels')?.async('string')
  const link = `<Relationship Id="rId99" Type="${REL}/drawing" Target="../drawings/drawing1.xml"/></Relationships>`
  zip.file('xl/worksheets/_rels/sheet1.xml.rels', old ? old.replace('</Relationships>', link) : `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${link}`)
  await edit('xl/worksheets/sheet1.xml', x => x.replace(/(<tableParts|<\/worksheet>)/, '<drawing r:id="rId99"/>$1'))
  await edit('[Content_Types].xml', x => x.replace('</Types>', `<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>${charts.map((_, i) => `<Override PartName="/xl/charts/chart${i + 1}.xml" ContentType="${mime}"/>`).join('')}${Object.entries(files).map(([path, f]) => `<Override PartName="/${path}" ContentType="${f.mime}"/>`).join('')}</Types>`))
  if (names) await edit('xl/workbook.xml', x => x.replace(/<calcPr/, `<definedNames>${names}</definedNames><calcPr`))
  return zip.generateAsync({ type: 'nodebuffer' })
}

/** The charts of a file and their neighbours, as text. */
export async function partsOf(file: Buffer, like = /./): Promise<Record<string, string>> {
  const zip = await JSZip.loadAsync(file)
  const out: Record<string, string> = {}
  for (const f of Object.values(zip.files)) if (!f.dir && like.test(f.name)) out[f.name] = await f.async('string')
  return out
}
