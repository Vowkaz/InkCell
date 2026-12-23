import { format, isDateFormat } from 'numfmt'
import type { CellView } from './types.ts'

export const isDateFmt = (code: string | undefined) => !!code && isDateFormat(code)

/** The text shown for a cell. */
export function display(cell: CellView, locale = 'en-US'): string {
  const { v } = cell
  if (v === null) return ''
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
  if (typeof v === 'string') return v
  if (cell.s?.numFmt) {
    try { return format(cell.s.numFmt, v, { locale, throws: true }) } catch { /* unknown code: show the plain number */ }
  }
  const plain = Number(v.toPrecision(12))
  return Math.abs(plain) >= 1e15 || (plain !== 0 && Math.abs(plain) < 1e-9) ? String(plain) : plain.toLocaleString(locale, { useGrouping: false, maximumFractionDigits: 12 })
}

/** Where decimals use a comma, a typed "1.234,56" means 1234.56. Anything else is returned unchanged. */
export function typedNumber(text: string, locale: string): string {
  if ((1.5).toLocaleString(locale)[1] !== ',') return text
  return /^-?(\d{1,3}(\.\d{3})+|\d+),\d+$/.test(text.trim()) ? text.trim().replaceAll('.', '').replace(',', '.') : text
}

/** The text to start from when a cell is edited by hand. */
export function editable(cell: CellView): string {
  if (cell.f) return cell.f
  if (typeof cell.v === 'number' && isDateFmt(cell.s?.numFmt)) {
    return display({ v: cell.v, s: { numFmt: Number.isInteger(cell.v) ? 'yyyy-mm-dd' : 'yyyy-mm-dd hh:mm' } })
  }
  return cell.v === null ? '' : String(cell.v)
}
