#!/usr/bin/env node
// Stands in for the `claude` CLI: gives the answers in FAKE_REPLIES, one per call.
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
const args = process.argv.slice(2)
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true })); process.exit(0) }
let input = ''
for await (const d of process.stdin) input += d
const { FAKE_LOG: log, FAKE_REPLIES: replies } = process.env
// PDFs are read at the same time, so a PDF brings its own answer: what follows its first line.
const pdf = args.includes('stream-json') && args.includes('--input-format') ? JSON.parse(input).message.content[0].source.data : null
const call = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(l => !JSON.parse(l).pdf).length : 0
const at = args.indexOf('--resume')
appendFileSync(log, JSON.stringify({ input: pdf ? JSON.parse(input).message.content[1].text : input, pdf: !!pdf, saved: !args.includes('--no-session-persistence'), session: at > 0 ? args[at + 1] : null, tools: args[args.indexOf('--tools') + 1], allowed: args.includes('--allowedTools') ? args[args.indexOf('--allowedTools') + 1] : null }) + '\n')
const reply = pdf ? Buffer.from(pdf, 'base64').toString().split('\n').slice(1).join('\n') : JSON.parse(readFileSync(replies, 'utf8'))[call]
const out = m => console.log(JSON.stringify(m))
out({ type: 'system', subtype: 'init', session_id: `session-${call}` })
if (reply?.hang) await new Promise(r => setTimeout(r, 60_000))
if (typeof reply !== 'string') { out({ type: 'result', is_error: true, result: reply?.fail ?? 'no reply left' }); process.exit(1) }
out({ type: 'result', is_error: false, result: reply })
