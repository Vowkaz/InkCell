// Checks that the installed `claude` can edit a sheet in two steps, on the subscription login.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { perform } from '../server/agent.ts'
import { Workbook } from '../server/workbook.ts'

const wb = new Workbook(Workbook.empty())
wb.setCells('Sheet1', 'A1', [['Item', 'Price'], ['Pen', 100], ['Paper', 50]])
const args = process.argv.slice(2)
const web = args.includes('--web')
const started = Date.now()
const res = await perform({
  text: args.find(a => a !== '--web') ?? 'Add a column with the price plus 10%', model: 'sonnet', web, snapshot: wb.snapshot(), history: [], chat: [],
  cwd: mkdtempSync(join(tmpdir(), 'inkcell-probe-')), signal: new AbortController().signal, onPhase: p => console.log(`${((Date.now() - started) / 1000).toFixed(1)}s ${p}`),
})
console.log(`${((Date.now() - started) / 1000).toFixed(1)}s end`)
console.log(res.script)
if (res.web) console.log(JSON.stringify(res.web, null, 1))
if (res.snapshot) {
  const out = new Workbook(res.snapshot)
  console.log(res.summary, out.view('Sheet1', out.range('Sheet1', 'A1:D16')).map(r => r.map(c => c.v)))
} else console.log(res)
process.exit('error' in res ? 1 : 0)
