export type Raw = string | number | boolean | null

export interface Style {
  bold?: boolean
  italic?: boolean
  color?: string
  bg?: string
  align?: 'left' | 'center' | 'right'
  wrap?: boolean
  /** Excel number format code, e.g. `#,##0.00` */
  numFmt?: string
}

/** Zero-based, inclusive. */
export interface Rect { r1: number; c1: number; r2: number; c2: number }
export interface Change extends Rect { tab: string }

/** Values are the text shown in `en-US`, and an empty cell is "". With `keep`, only these show; without it, only these are hidden. */
export interface Filter { keep: boolean; values: string[] }
/** A list with its headers in the first row. Filters go by column of the tab. */
export interface Table extends Rect { filters: Record<number, Filter> }

export interface TabInfo {
  name: string; rows: number; cols: number; widths: Record<number, number>
  /** Only the rows that are not of the standard height, in pixels. */
  heights?: Record<number, number>
  /** Tables never overlap. */
  tables?: Table[]
  /** Rows left out by the filters, as first and last of each run. */
  hidden?: [number, number][]
}

/** One of the different values of a column, and a cell to show it from. */
export interface ColumnValue { key: string; cell: CellView; count: number }
/** Totals of a selection. Dates have no sum, and `numFmt` is there when every number has the same one. */
export interface Stats { count: number; numbers: number; sum?: number; min?: number; max?: number; numFmt?: string }

/** What the grid needs to draw one cell. */
export interface CellView { v: Raw; f?: string; e?: true; s?: Style }

export interface Snapshot {
  styles: Style[]
  tabs: { name: string; cells: Raw[][]; styles: (number | null)[][]; widths: Record<number, number>; heights?: Record<number, number>; tables?: Table[]
    /** Workbooks saved when a tab had only one table. */
    table?: Table }[]
}

export interface Revision {
  id: number
  kind: 'import' | 'claude' | 'manual' | 'undo'
  label: string
  /** Cells written, then cells whose result changed because of them. */
  changes: Change[]
  createdAt: number
}

/** What a web search brought back for one question. */
export interface Finding {
  question: string
  answer: string
  /** Something the person should know, such as sources that disagree. */
  note?: string
  sources: { title: string; url: string }[]
}

/** What was read from one PDF. */
export interface Doc {
  file: string
  kind: string | null
  issuer: string | null
  taxId: string | null
  holder: string | null
  period: string | null
  items: { page: number; section: string | null; code: string | null; label: string; source: string | null; values: { name: string; value: number | null }[]; doubt: string | null }[]
}

export interface Message {
  id: number
  role: 'user' | 'claude'
  text: string
  status: 'ok' | 'cancelled' | 'error'
  revisionId: number | null
  /** What changed, one line each. */
  steps: string[]
  script: string | null
  /** What was looked up on the web for this answer. */
  web: Finding[] | null
  createdAt: number
}

export interface BookInfo { id: number; name: string; updatedAt: number }

export interface BookState extends BookInfo {
  version: number
  tabs: TabInfo[]
  messages: Message[]
  revisions: Revision[]
  turn: TurnState | null
  /** PDFs that were read and are not in the workbook yet, and how many could not be read. */
  waiting: { read: number; failed: number } | null
}

export type Phase = 'reading' | 'writing' | 'searching' | 'running' | 'checking' | 'fixing'
export interface TurnState { phase: Phase }

export type ServerEvent =
  | { type: 'state'; state: BookState }
  | { type: 'phase'; phase: Phase }
