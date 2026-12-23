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

export interface TabInfo { name: string; rows: number; cols: number; widths: Record<number, number> }

/** What the grid needs to draw one cell. */
export interface CellView { v: Raw; f?: string; e?: true; s?: Style }

export interface Snapshot {
  styles: Style[]
  tabs: { name: string; cells: Raw[][]; styles: (number | null)[][]; widths: Record<number, number> }[]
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
}

export type Phase = 'writing' | 'searching' | 'running' | 'checking' | 'fixing'
export interface TurnState { phase: Phase }

export type ServerEvent =
  | { type: 'state'; state: BookState }
  | { type: 'phase'; phase: Phase }
