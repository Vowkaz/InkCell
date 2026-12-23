// Proves the installed `claude` CLI can edit a sheet through one MCP tool, on the subscription login.
import http from 'node:http'
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'

const cells: Record<string, string> = { A1: 'Price', A2: '100' }
const srv = http.createServer(async (req, res) => {
  const mcp = new McpServer({ name: 'sheets', version: '0.1.0' })
  mcp.registerTool('set_cell', { description: 'Set one cell', inputSchema: { cell: z.string(), value: z.string() } }, async ({ cell, value }) => {
    cells[cell] = value
    return { content: [{ type: 'text', text: 'ok' }] }
  })
  const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
  await mcp.connect(t)
  await t.handleRequest(req, res)
})
srv.listen(0, '127.0.0.1', () => {
  const port = (srv.address() as { port: number }).port
  const env = { ...process.env }
  for (const k of Object.keys(env)) if (/^(ANTHROPIC_|CLAUDECODE$|CLAUDE_CODE_)/.test(k)) delete env[k]
  const p = spawn('claude', ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--tools', '', '--strict-mcp-config',
    '--mcp-config', JSON.stringify({ mcpServers: { sheets: { type: 'http', url: `http://127.0.0.1:${port}/` } } }),
    '--allowedTools', 'mcp__sheets', '--setting-sources', '', '--disable-slash-commands', '--model', 'sonnet',
    '--system-prompt', 'You edit a spreadsheet with your tools.'], { env, cwd: mkdtempSync(join(tmpdir(), 'sheets-probe-')), stdio: ['pipe', 'pipe', 'inherit'] })
  p.stdin.end('A1 is "Price", A2 is 100. Put the header "With margin" in B1 and a formula adding 10% in B2.')
  let out = ''
  p.stdout.on('data', d => (out += d))
  p.on('close', code => {
    for (const l of out.split('\n').filter(Boolean)) {
      const m = JSON.parse(l)
      if (m.type === 'system' && m.subtype === 'init') console.log('init', JSON.stringify({ tools: m.tools, mcp: m.mcp_servers, apiKeySource: m.apiKeySource, plugins: m.plugins, skills: m.skills, model: m.model }))
      else if (m.type === 'result') console.log('result', JSON.stringify(m).slice(0, 900))
      else if (m.type !== 'stream_event') console.log(m.type, JSON.stringify(m).slice(0, 260))
    }
    console.log('exit', code, cells)
    srv.close()
    process.exit(cells.B2?.startsWith('=') ? 0 : 1)
  })
})
