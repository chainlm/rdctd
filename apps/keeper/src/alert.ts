// Alert delivery: one JSON POST to ALERT_WEBHOOK_URL. `text` (Slack) and `content` (Discord) carry the same line, so
// either kind of incoming webhook works. Never throws, and logs only the host: the URL itself is a credential.
import { errText, hostOf, type Logger } from './log.ts'

export function webhookAlert(
  url: string | undefined,
  log: Logger,
  fetchImpl: typeof fetch = fetch,
): (text: string) => Promise<void> {
  if (!url) return async () => {}
  const host = hostOf(url)
  return async (text) => {
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, content: text.slice(0, 1900) }),
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) log('alert.failed', { host, status: res.status })
    } catch (e) {
      log('alert.failed', { host, error: errText(e) })
    }
  }
}
