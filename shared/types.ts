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
/** With `chart`, what changed is that chart, and the cells are those under it. */
export interface Change extends Rect { tab: string; chart?: number }

/** Values are the text shown in `en-US`, and an empty cell is "". With `keep`, only these show; without it, only these are hidden. */
export interface Filter { keep: boolean; values: string[] }
/** A list with its headers in the first row. Filters go by column of the tab. */
export interface Table extends Rect { filters: Record<number, Filter> }

/** Cells that a chart reads, all in one tab. A whole column or row goes up to the limit of Excel. */
export interface ChartRef { tab: string; areas: Rect[] }
/** The cell under the top left corner, how far into it, and the size, in pixels. */
export interface ChartAt { r: number; c: number; dx: number; dy: number; w: number; h: number }
/** Another file of the package that a chart needs, such as its colours. `id` is what the XML calls it. */
export interface ChartPart { id: string; rel: string; path: string; mime: string; data: string; parts?: ChartPart[] }
/** The XML is the chart. The cells it reads stay out of it, in the order they appear there, so they can follow the workbook. */
export interface Chart {
  id: number
  at: ChartAt
  refs: ChartRef[]
  xml: string
  parts?: ChartPart[]
  /** Its element in the drawing of the sheet, with its name and description. */
  frame?: string
  /** Both corners as the file had them, while nobody moves or resizes it. Offsets are in EMU. */
  anchor?: { from: Corner; to: Corner; as?: string }
}
export interface Corner { r: number; c: number; dx: number; dy: number }

/** Series drawn the same way. */
export interface ChartGroup { kind: 'bar' | 'line' | 'area' | 'pie' | 'doughnut' | 'scatter'; series: number[]; horizontal?: true; stack?: 'stacked' | 'percent'
  /** Its values go by the axis on the right. */
  second?: true
  /** The space between groups of bars and how much bars cover each other, in percent of a bar. */
  gap?: number; overlap?: number; hole?: number }
export interface ChartSeries { name: string
  /** `none` is a series made invisible on purpose, such as the base of floating bars. */
  color: string
  values: (number | null)[]; x?: (number | null)[]; noLine?: true; markers?: true; smooth?: true; labels?: 'value' | 'percent'; numFmt?: string
  /** The colour of each point, where it has its own. */
  colors?: (string | null)[] }
export interface ChartAxis { title?: string; min?: number; max?: number; numFmt?: string; grid?: true; hidden?: true; reversed?: true }
/** What the screen gets of a chart. Without `drawn`, the app keeps the chart but cannot show it. */
export interface ChartView {
  id: number; at: ChartAt; name: string; ranges: string[]
  /** The kind of chart as the file calls it, such as `bar`, `bar+line` or `waterfall`. */
  type: string
  drawn: boolean
  /** It has details that only show in Excel. */
  simplified?: true
  /** How many points there are, when only some of them are here. */
  sampled?: number
  title?: string; legend?: 'l' | 'r' | 't' | 'b'; blanks?: 'gap' | 'zero' | 'span'
  categories?: CellView[]; groups?: ChartGroup[]; series?: ChartSeries[]; x?: ChartAxis; y?: ChartAxis; y2?: ChartAxis
}

export interface TabInfo {
  name: string; rows: number; cols: number; widths: Record<number, number>
  /** Only the rows that are not of the standard height, in pixels. */
  heights?: Record<number, number>
  /** Tables never overlap. */
  tables?: Table[]
  /** Rows left out by the filters, as first and last of each run. */
  hidden?: [number, number][]
  /** How many charts it has. */
  charts?: number
}

/** One of the different values of a column, and a cell to show it from. */
export interface ColumnValue { key: string; cell: CellView; count: number }
/** Totals of a selection. Dates have no sum, and `numFmt` is there when every number has the same one. */
export interface Stats { count: number; numbers: number; sum?: number; min?: number; max?: number; numFmt?: string }

/** What the grid needs to draw one cell. */
export interface CellView { v: Raw; f?: string; e?: true; s?: Style }

export interface Snapshot {
  styles: Style[]
  tabs: { name: string; cells: Raw[][]; styles: (number | null)[][]; widths: Record<number, number>; heights?: Record<number, number>; tables?: Table[]; charts?: Chart[]
    /** Workbooks saved when a tab had only one table. */
    table?: Table }[]
  /** The theme of the file, kept for the colours of its charts. */
  theme?: string
  /** The id of the next chart. Ids are not used again. */
  nextChart?: number
}

/** Who did something. The id is the same in every tab of a browser, and says nothing about the secret it comes from. */
export interface Author { id: string; name: string
  /** A program. In personal mode it only gave its name, which is a label and not a proof. In team mode it has a key. */
  agent?: true }
/** Someone with the workbook open, one for each tab of a browser. `n` is the lowest number free, and gives the colour. Without a chosen name, it is `Guest n`. */
export interface Person extends Author { n: number; at?: { tab: string; range: Rect } }

/** Someone who can come in when team mode is on. */
export interface Account { id: number; name: string; kind: 'person' | 'agent'; admin: boolean; status: 'invited' | 'active' | 'cancelled' }
/** Whether there are accounts, and whose this one is. */
export interface SessionState { team: boolean; account: Account | null }

/** What someone can do with a workbook: open and export it, change it, or also decide who else can. */
export type Role = 'read' | 'edit' | 'manage'
/** What a link to a workbook gives. */
export type LinkRole = 'read' | 'edit'
/** Who can open a workbook. `team` is every person, but not the agents. */
export interface AccessState { link: { code: string; role: LinkRole } | null; team: Role | null; accounts: (Pick<Account, 'id' | 'name' | 'kind' | 'admin'> & { role: Role | null })[] }
export type LogEvent = 'team-on' | 'team-off' | 'signed-in' | 'sign-in-failed' | 'key-failed' | 'signed-out' | 'joined' | 'password-changed'
  | 'account-added' | 'account-renewed' | 'account-cancelled' | 'access' | 'opened' | 'exported' | 'renamed' | 'deleted' | 'link' | 'linked'
/** `who` is null for the command on the computer and for whoever is not known. `subject` is the account that was changed, or the old name of a workbook.
 * In `access`, no subject is the whole team, and no role means it was taken away. In the events of accounts, `manage` is an administrator. */
export interface LogEntry { id: number; at: number; event: LogEvent; who: { id: number; name: string } | null; book: { id: number; name: string } | null; subject: string | null; role: Role | null
  /** Only for what failed. */
  address: string | null }

export interface Revision {
  id: number
  kind: 'import' | 'claude' | 'manual' | 'undo'
  label: string
  /** Cells written, then cells whose result changed because of them. */
  changes: Change[]
  createdAt: number
  /** For a request, the person who asked. Null when the app does not know, as in old workbooks. */
  author: Author | null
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
  author: Author | null
}

/** What a workbook is for, for agents to choose one. Checked before `updatedAt`, it may be out of date. */
export interface About { about: string | null; aboutAt: number | null; tabNames: string[] }

export interface BookInfo extends Partial<About> { id: number; name: string; updatedAt: number
  /** What this account can do with it, in the list of team mode. */
  role?: Role }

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
export interface TurnState { phase: Phase
  /** It was asked in the conversation of someone else. */
  other?: true }

export type ServerEvent =
  | { type: 'state'; state: BookState }
  | { type: 'phase'; phase: Phase }
  /** Which of the people is this tab. */
  | { type: 'you'; n: number; id: string }
  | { type: 'people'; people: Person[] }
  /** What this account can do here, at first and whenever it changes. Only in team mode. */
  | { type: 'role'; role: Role }
  /** The workbook was deleted. */
  | { type: 'gone' }

/** Where another device can reach this computer. */
export interface Address { ip: string; kind: 'network' | 'tailscale' }
export type ShareState = { on: false } | { on: true; port: number; key: string; addresses: Address[] }
