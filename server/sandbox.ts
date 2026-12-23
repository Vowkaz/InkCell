import { Worker } from 'node:worker_threads'
import type { Change, Doc, Snapshot } from '../shared/types.ts'

export interface Job { snapshot: Snapshot; script: string; documents?: Doc[] }

export interface Outcome {
  /** Why the script stopped, if it did. */
  error: string | null
  changed: boolean
  snapshot: Snapshot
  changes: Change[]
  /** What changed, for the user. */
  summary: string[]
  /** What Claude needs to check the result. */
  report: string
  reply: string | null
}

const LIMIT_MS = 60_000

/** Runs a script on a copy of the workbook, in its own thread, so it can always be stopped. */
export function runScript(job: Job, signal: AbortSignal): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./sandbox-worker.ts', import.meta.url), { workerData: job })
    const end = (fn: () => void) => { clearTimeout(timer); signal.removeEventListener('abort', stop); void worker.terminate(); fn() }
    const failed = (error: string) => end(() => resolve({ error, changed: false, snapshot: job.snapshot, changes: [], summary: [], report: '', reply: null }))
    const stop = () => failed('Stopped.')
    const timer = setTimeout(() => failed(`The script took more than ${LIMIT_MS / 1000} seconds. Write blocks and use fill instead of going cell by cell.`), LIMIT_MS)
    worker.once('message', (m: Outcome) => end(() => resolve(m)))
    worker.once('error', e => end(() => reject(e)))
    signal.addEventListener('abort', stop, { once: true })
    if (signal.aborted) stop()
  })
}
