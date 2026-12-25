import { homedir } from 'node:os'
import { buildApp } from './app.ts'
import { dataDir } from './data-dir.ts'

const port = Number(process.env.PORT ?? 4680)
// Open to the network only when the person asks for it: without team mode there is no sign-in.
const host = process.env.INKCELL_HOST || '127.0.0.1'
const everywhere = ['0.0.0.0', '::'].includes(host)
const allowed = (process.env.INKCELL_ALLOWED_HOSTS ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
if (!everywhere) allowed.push(host.includes(':') ? `[${host}]` : host.toLowerCase())
const { app, accounts } = await buildApp(dataDir(homedir(), process.env), allowed, port ? port + 1 : 0, process.env.INKCELL_PROXY === '1')
await app.listen({ host, port })
const local = ['127.0.0.1', 'localhost', '::1'].includes(host)
console.log(`InkCell is running at http://${local || everywhere ? 'localhost' : allowed.at(-1)}:${port}`)
if (!local) {
  if (accounts.on()) console.warn('InkCell is open to the network in team mode. Put it behind HTTPS: without it, passwords and keys can be read on the way.')
  else console.warn('Warning: InkCell is open to the network and has no sign-in. Anyone who reaches this port can read, change and delete your workbooks, and use your Claude plan. Block it with a firewall, VPN or proxy.')
  if (everywhere && !allowed.length) console.warn('Other devices are still refused: list the addresses they will use in INKCELL_ALLOWED_HOSTS, for example INKCELL_ALLOWED_HOSTS=192.168.0.10')
}
for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, () => { void app.close().then(() => process.exit(0)) })
