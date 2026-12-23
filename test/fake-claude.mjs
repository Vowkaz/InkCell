#!/usr/bin/env node
// Stands in for the `claude` CLI: runs the JSON script in the last line of the prompt.
import { appendFileSync } from 'node:fs'
const args = process.argv.slice(2)
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true })); process.exit(0) }
let input = ''
for await (const d of process.stdin) input += d
const at = args.indexOf('--resume')
const session = at > 0 ? args[at + 1] : 'session-1'
if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, JSON.stringify({ input, session: at > 0 ? session : null, key: process.env.ANTHROPIC_API_KEY ?? null }) + '\n')
const url = JSON.parse(args[args.indexOf('--mcp-config') + 1]).mcpServers.sheets.url
const out = m => console.log(JSON.stringify(m))
out({ type: 'system', subtype: 'init', session_id: session })
for (const [op, a, b] of JSON.parse(input.trim().split('\n').at(-1))) {
  if (op === 'say') out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: a } } })
  if (op === 'hang') await new Promise(r => setTimeout(r, 60_000))
  if (op === 'fail') { out({ type: 'result', is_error: true, result: a }); process.exit(1) }
  if (op === 'tool') {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: a, arguments: b } }) })
    const text = (await res.json()).result.content[0].text
    out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: `[${text}]` } } })
  }
}
out({ type: 'result', is_error: false, result: 'ok' })
