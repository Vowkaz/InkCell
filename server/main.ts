import { homedir } from 'node:os'
import { join } from 'node:path'
import { buildApp } from './app.ts'

const port = Number(process.env.PORT ?? 4680)
const dataDir = process.env.SHEETS_DATA ?? join(homedir(), '.local', 'share', 'sheets')
// Open to the network only when the person asks for it: there is no sign-in.
const host = process.env.SHEETS_HOST || '127.0.0.1'
const everywhere = ['0.0.0.0', '::'].includes(host)
const allowed = (process.env.SHEETS_ALLOWED_HOSTS ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
if (!everywhere) allowed.push(host.includes(':') ? `[${host}]` : host.toLowerCase())
const { app } = await buildApp(dataDir, allowed)
await app.listen({ host, port })
const local = ['127.0.0.1', 'localhost', '::1'].includes(host)
console.log(`Sheets is running at http://${local || everywhere ? 'localhost' : allowed.at(-1)}:${port}`)
if (!local) {
  console.warn('Warning: Sheets is open to the network and has no sign-in. Anyone who reaches this port can read, change and delete your workbooks, and use your Claude plan. Block it with a firewall, VPN or proxy.')
  if (everywhere && !allowed.length) console.warn('Other devices are still refused: list the addresses they will use in SHEETS_ALLOWED_HOSTS, for example SHEETS_ALLOWED_HOSTS=192.168.0.10')
}
for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, () => { void app.close().then(() => process.exit(0)) })
