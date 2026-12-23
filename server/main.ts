import { homedir } from 'node:os'
import { join } from 'node:path'
import { buildApp } from './app.ts'

const port = Number(process.env.PORT ?? 4680)
const dataDir = process.env.SHEETS_DATA ?? join(homedir(), '.local', 'share', 'sheets')
const { app } = await buildApp(dataDir)
await app.listen({ host: '127.0.0.1', port })
console.log(`Sheets is running at http://localhost:${port}`)
for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, () => { void app.close().then(() => process.exit(0)) })
