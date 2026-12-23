/** Rows of a CSV file, or of cells copied from another spreadsheet (tabs). Quoted fields may hold delimiters and line breaks. */
export function splitDelimited(src: string, delimiter: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (quoted) {
      if (ch !== '"') cur += ch
      else if (src[i + 1] === '"') { cur += '"'; i++ }
      else quoted = false
    } else if (ch === '"' && cur === '') quoted = true
    else if (ch === delimiter) { row.push(cur); cur = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      row.push(cur); rows.push(row); row = []; cur = ''
    } else cur += ch
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row) }
  return rows
}
