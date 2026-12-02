// One JSON line per event on stdout (Coolify keeps the container log). Values under secret-looking keys are masked
// and long strings are cut, so a key or a webhook URL can never end up in the log by accident. URLs are logged as
// their host only (`hostOf`): RPC URLs often carry an API key in the path or query.
const SECRET_KEY =
  /(secret|password|authorization|cookie|jwt|bearer|private_?key|api_?key|access_?token|refresh_?token|webhook)/i

function clean(value: unknown, depth = 0): unknown {
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'string') return value.length > 500 ? `${value.slice(0, 500)}…` : value
  if (value instanceof Error) return value.message.slice(0, 500)
  if (!value || typeof value !== 'object' || depth > 4) return value
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => clean(v, depth + 1))
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEY.test(k) ? '[redacted]' : clean(v, depth + 1)
  return out
}

export type Logger = (event: string, fields?: Record<string, unknown>) => void

export const log: Logger = (event, fields = {}) => {
  const line = JSON.stringify({ t: new Date().toISOString(), event, ...(clean(fields) as object) })
  console.log(line)
}

export const silent: Logger = () => {}

/** The host of a URL (no path, query or credentials), or '?' when it does not parse. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return '?'
  }
}

/** viem errors embed the request URL (and so any API key in it) in their message: keep the first line, and replace
 *  every URL by its host. */
export function errText(e: unknown): string {
  const msg =
    e instanceof Error ? (e as Error & { shortMessage?: string }).shortMessage || e.message : String(e)
  return msg
    .split('\n')[0]!
    .replace(/https?:\/\/[^\s"')]+/g, (u) => `<${hostOf(u)}>`)
    .slice(0, 300)
}
