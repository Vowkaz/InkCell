import { chmodSync, existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { dataDir } from './data-dir.ts'
import { Store } from './store.ts'

const USAGE = `Usage:
  npm run team -- on NAME       turn team mode on, with NAME as the first administrator
  npm run team -- invite NAME   new invitation, for someone who forgot the password
  npm run team -- off           turn it off: anyone on this computer has full access again
  npm run team                  see how it is`

const [action = 'status', ...rest] = process.argv.slice(2)
const name = rest.join(' ').trim()
const give = (who: string, code: string) => console.log(`Invitation for ${who}. It works once, for 72 hours:\n\n  ${code}\n\nOn this computer, open http://localhost:${process.env.PORT ?? 4680}/#invite-${code}\n`)

/** Only whoever can run commands on the computer decides the mode, so there is no route for it. */
function run() {
  if (!['on', 'off', 'invite', 'status'].includes(action) || (action === 'invite' && !name)) throw new Error(USAGE)
  const dir = dataDir(homedir(), process.env), file = join(dir, 'inkcell.db')
  mkdirSync(dir, { recursive: true })
  const store = new Store(file), { accounts } = store
  try {
    if (action === 'on') {
      // Before the first secret goes in: other users of this computer could read the file.
      for (const f of [file, `${file}-wal`, `${file}-shm`]) if (existsSync(f)) chmodSync(f, 0o600)
      const made = accounts.turnOn(name)
      console.log('Team mode is on. Every request now needs an account, also on this computer.')
      if (made) give(made.name, made.invite)
      else console.log('The accounts from before still work, and an administrator can invite others.')
    } else if (action === 'off') {
      accounts.turnOff()
      console.log('Team mode is off. Any person or program on this computer has full access. The accounts are kept.')
    } else if (action === 'invite') give(name, accounts.inviteByName(name))
    else {
      console.log(`Team mode is ${accounts.on() ? 'on' : 'off'}.`)
      for (const a of accounts.list()) console.log(`  ${a.name} (${a.kind}${a.admin ? ', administrator' : ''}, ${a.status})`)
    }
  } finally { store.close() }
}
try { run() } catch (e) { console.error((e as Error).message); process.exitCode = 1 }
