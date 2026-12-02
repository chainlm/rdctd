// Delivery (one webhook, the keeper's body), the hourly cap for on-chain alerts, and the condition tracker behind
// the liveness and settings checks: one alert when a problem has lasted long enough, a reminder while it lasts, one
// recovery message when it clears.
import { hostOf } from './config.ts'
import type { Alert } from './format.ts'

export type Logger = (event: string, fields?: Record<string, unknown>) => void

export const PREFIX = '[monitor] '
/** Discord caps `content` at 2000 characters, Telegram a message at 4096. */
export const MAX_TEXT = 3_500
export const MAX_CONTENT = 1_900

/** The JSON body: `text` (Slack, Telegram, generic receivers) and `content` (Discord) carry the same message, as in
 *  apps/keeper/src/alert.ts. */
export function webhookBody(text: string): { text: string; content: string } {
  const full = `${PREFIX}${text}`
  const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
  return { text: cut(full, MAX_TEXT), content: cut(full, MAX_CONTENT) }
}

export interface Sink {
  /** True when delivered (or printed / logged): false only when a webhook POST failed. Never throws. */
  send(alert: Alert): Promise<boolean>
}

export function createSink(o: {
  url?: string
  dryRun: boolean
  log: Logger
  fetchImpl?: typeof fetch
  print?: (s: string) => void
}): Sink {
  const f = o.fetchImpl ?? fetch
  const print = o.print ?? ((s: string) => console.log(s))
  const host = o.url ? hostOf(o.url) : undefined
  return {
    async send(alert) {
      const body = webhookBody(alert.text)
      if (o.dryRun || !o.url) {
        o.log('monitor.alert', {
          key: alert.key,
          severity: alert.severity,
          delivered: false,
          dryRun: o.dryRun,
          text: alert.text,
        })
        if (o.dryRun) print(`\n${body.text}\n`)
        return true
      }
      try {
        const res = await f(o.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(10_000),
        })
        o.log('monitor.alert', {
          key: alert.key,
          severity: alert.severity,
          delivered: res.ok,
          status: res.status,
          text: alert.text,
        })
        if (!res.ok) o.log('monitor.alert_failed', { host, status: res.status })
        return res.ok
      } catch (e) {
        o.log('monitor.alert', {
          key: alert.key,
          severity: alert.severity,
          delivered: false,
          text: alert.text,
        })
        o.log('monitor.alert_failed', { host, error: (e as Error).message.slice(0, 200) })
        return false
      }
    },
  }
}

/** At most `max` per rolling hour. */
export function hourlyCap(max: number, now: () => number = Date.now) {
  const sent: number[] = []
  return {
    take(): boolean {
      const t = now()
      while (sent.length && t - sent[0]! >= 3_600_000) sent.shift()
      if (sent.length >= max) return false
      sent.push(t)
      return true
    },
  }
}

const mins = (ms: number) => (ms < 90_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`)

interface Condition {
  badSince?: number
  alertedAt?: number
  detail?: string
}

/** Problems that come and go. `update` returns the alert to send now, if any; the caller delivers it. */
export function createConditions(o: { network: string; remindMs: number; now?: () => number }) {
  const now = o.now ?? Date.now
  const all = new Map<string, Condition>()
  return {
    /** `ok`: the check passed. `forMs`: how long it must fail before the first alert. */
    update(
      key: string,
      ok: boolean,
      o2: { title: string; detail?: string; forMs: number; critical?: boolean },
    ): Alert | undefined {
      const t = now()
      const c = all.get(key) ?? {}
      all.set(key, c)
      if (ok) {
        const was = c.alertedAt !== undefined
        const since = c.badSince
        c.badSince = undefined
        c.alertedAt = undefined
        c.detail = undefined
        if (!was || since === undefined) return undefined
        return {
          key: `${key}:ok`,
          severity: 'info',
          text: `${o.network}: RECOVERED ${o2.title} (was failing for ${mins(t - since)})`,
        }
      }
      c.badSince ??= t
      c.detail = o2.detail
      if (t - c.badSince < o2.forMs) return undefined
      if (c.alertedAt !== undefined && t - c.alertedAt < o.remindMs) return undefined
      const reminder = c.alertedAt !== undefined
      c.alertedAt = t
      return {
        key,
        severity: o2.critical ? 'critical' : 'warning',
        text:
          `${o.network}${o2.critical ? ' CRITICAL' : ''}: ${reminder ? 'STILL ' : ''}${o2.title} for ${mins(t - c.badSince)}` +
          `${o2.detail ? `: ${o2.detail}` : ''}`,
      }
    },
    /** The alert `update` returned for `key` was not delivered: the next failing update tries again. */
    unsent(key: string) {
      const c = all.get(key)
      if (c) c.alertedAt = undefined
    },
    /** Keys currently failing (for /health). */
    failing(): string[] {
      return [...all].filter(([, c]) => c.badSince !== undefined).map(([k]) => k)
    },
  }
}
