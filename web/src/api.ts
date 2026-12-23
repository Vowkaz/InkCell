export async function api<T = void>(method: string, url: string, body?: unknown): Promise<T> {
  const form = body instanceof FormData
  let res: Response
  try {
    res = await fetch(`/api${url}`, { method, ...(body !== undefined && { body: form ? body : JSON.stringify(body) }), headers: body !== undefined && !form ? { 'content-type': 'application/json' } : {} })
  } catch { throw new Error('Sheets is not running. Start it again with `npm start`.') }
  const text = await res.text()
  const data = text ? JSON.parse(text) : undefined
  if (!res.ok) throw new Error(data?.error ?? `The app answered with error ${res.status}.`)
  return data as T
}
