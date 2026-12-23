import type { Rect } from './types.ts'

export function colName(c: number): string {
  let s = ''
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

export function colIndex(name: string): number {
  let n = 0
  for (const ch of name.toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64
  return n - 1
}

export const cellName = (r: number, c: number) => `${colName(c)}${r + 1}`

export function rectName(x: Rect): string {
  const a = cellName(x.r1, x.c1)
  const b = cellName(x.r2, x.c2)
  return a === b ? a : `${a}:${b}`
}

/** Parses `B2`, `B2:C5`, `B:C` and `3:5`. Whole rows and columns are limited to the used size. */
export function parseRange(text: string, used: { rows: number; cols: number }): Rect {
  const m = /^\$?([A-Za-z]{1,3})?\$?(\d+)?(?::\$?([A-Za-z]{1,3})?\$?(\d+)?)?$/.exec(text.trim())
  const bad = () => new Error(`"${text}" is not a valid range. Use forms like B2, B2:C5, B:C or 3:5.`)
  if (!m || (!m[1] && !m[2])) throw bad()
  const ranged = text.includes(':')
  if (!ranged && (!m[1] || !m[2])) throw bad()
  if (ranged && (!!m[1] !== !!m[3] || !!m[2] !== !!m[4])) throw bad()
  const c1 = m[1] ? colIndex(m[1]) : 0
  const r1 = m[2] ? Number(m[2]) - 1 : 0
  const c2 = !ranged ? c1 : m[3] ? colIndex(m[3]) : Math.max(used.cols - 1, 0)
  const r2 = !ranged ? r1 : m[4] ? Number(m[4]) - 1 : Math.max(used.rows - 1, 0)
  if (r1 < 0 || r2 < 0) throw bad()
  return { r1: Math.min(r1, r2), c1: Math.min(c1, c2), r2: Math.max(r1, r2), c2: Math.max(c1, c2) }
}
