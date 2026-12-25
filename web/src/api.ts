import { fromServer, t } from './lang.ts'
import { tabKey } from './me.ts'

export async function api<T = void>(method: string, url: string, body?: unknown): Promise<T> {
  const form = body instanceof FormData
  let res: Response
  try {
    res = await fetch(`/api${url}`, { method, ...(body !== undefined && { body: form ? body : JSON.stringify(body) }), headers: { 'x-inkcell-tab': tabKey, ...(body !== undefined && !form && { 'content-type': 'application/json' }) } })
  } catch { throw new Error(t.value.notRunning) }
  const text = await res.text()
  const data = text ? JSON.parse(text) : undefined
  if (!res.ok) throw new Error(data?.error ? fromServer(data.error) : t.value.errorCode(res.status))
  return data as T
}
