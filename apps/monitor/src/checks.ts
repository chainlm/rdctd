// Liveness (HTTP checks, the indexer's lag, the monitor's own loop) and the settings that must hold (owner, price
// updater, protocol fee recipient), all as conditions: an alert once a problem has lasted, a reminder while it
// lasts, a recovery message when it clears.
import { isAddressEqual, type Address } from 'viem'
import type { createConditions } from './alerts.ts'
import type { HttpCheck } from './config.ts'
import type { Alert, Snapshot } from './format.ts'

type Conditions = ReturnType<typeof createConditions>

export interface Probe {
  ok: boolean
  detail?: string
}

const bust = (url: string) => `${url}${url.includes('?') ? '&' : '?'}monitor=${Date.now()}`

/** GET with a timeout; 2xx is up. The query busts the CDN cache, so the origin answers. */
export async function probeHttp(url: string, fetchImpl: typeof fetch = fetch): Promise<Probe> {
  try {
    const res = await fetchImpl(bust(url), {
      signal: AbortSignal.timeout(10_000),
      headers: { 'cache-control': 'no-cache' },
    })
    await res.body?.cancel().catch(() => {})
    return res.ok ? { ok: true } : { ok: false, detail: `HTTP ${res.status}` }
  } catch (e) {
    const name = (e as Error).name
    return {
      ok: false,
      detail: name === 'TimeoutError' || name === 'AbortError' ? 'no answer in 10 s' : 'unreachable',
    }
  }
}

/** The indexer API's `/lag`: `lagSeconds` above `maxLagS`, or no figure at all, is a problem. */
export async function probeLag(
  url: string,
  maxLagS: number,
  fetchImpl: typeof fetch = fetch,
): Promise<Probe> {
  try {
    const res = await fetchImpl(bust(url), { signal: AbortSignal.timeout(15_000) })
    if (!res.ok) return { ok: false, detail: `/lag answered HTTP ${res.status}` }
    const j = (await res.json()) as { lagSeconds?: unknown; lagBlocks?: unknown }
    const lag = typeof j.lagSeconds === 'number' && Number.isFinite(j.lagSeconds) ? j.lagSeconds : null
    if (lag === null)
      return { ok: false, detail: 'lag unknown (the indexer status or the chain head did not answer)' }
    const blocks = typeof j.lagBlocks === 'number' ? `, ${j.lagBlocks} blocks` : ''
    return lag > maxLagS
      ? { ok: false, detail: `${lag} s behind the chain${blocks} (limit ${maxLagS} s)` }
      : { ok: true }
  } catch {
    return { ok: false, detail: '/lag did not answer' }
  }
}

/** Every HTTP check and the lag, as condition updates. Returns the alerts to send. */
export async function runLiveness(o: {
  checks: HttpCheck[]
  lagUrl?: string
  maxLagS: number
  downForMs: number
  lagForMs: number
  conditions: Conditions
  self?: () => Probe
  fetchImpl?: typeof fetch
}): Promise<Alert[]> {
  const out: Alert[] = []
  const push = (a: Alert | undefined) => a && out.push(a)
  const probes = await Promise.all(o.checks.map((c) => probeHttp(c.url, o.fetchImpl)))
  o.checks.forEach((c, i) =>
    push(
      o.conditions.update(`http:${c.name}`, probes[i]!.ok, {
        title: `${c.name} not answering`,
        detail: probes[i]!.detail,
        forMs: o.downForMs,
      }),
    ),
  )
  if (o.lagUrl) {
    const p = await probeLag(o.lagUrl, o.maxLagS, o.fetchImpl)
    push(o.conditions.update('lag', p.ok, { title: 'indexer lagging', detail: p.detail, forMs: o.lagForMs }))
  }
  if (o.self) {
    const p = o.self()
    push(
      o.conditions.update('self', p.ok, { title: 'monitor loop stalled', detail: p.detail, forMs: o.downForMs }),
    )
  }
  return out
}

const isZero = (x: Address | undefined) => !x || BigInt(x) === 0n

/** The settings that must hold, read fresh from the chain (catches anything the event scan could have missed). */
export function settingsAlerts(
  s: Snapshot,
  expected: { owner: Address; updater?: Address; treasury?: Address },
  conditions: Conditions,
): Alert[] {
  const out: Alert[] = []
  const push = (a: Alert | undefined) => a && out.push(a)
  if (s.owner)
    push(
      conditions.update('owner', isAddressEqual(s.owner, expected.owner), {
        title: 'factory owner is not the expected owner',
        detail: `owner ${s.owner}, expected ${expected.owner} (MONITOR_EXPECTED_OWNER)`,
        forMs: 0,
        critical: true,
      }),
    )
  if (s.pendingOwner)
    push(
      conditions.update('pending-owner', isZero(s.pendingOwner), {
        title: 'factory ownership transfer pending',
        detail: `pending owner ${s.pendingOwner}`,
        forMs: 0,
        critical: !isAddressEqual(s.pendingOwner, expected.owner),
      }),
    )
  if (expected.updater && s.priceUpdater)
    push(
      conditions.update('updater', isAddressEqual(s.priceUpdater, expected.updater), {
        title: 'price updater is not the expected one',
        detail: `priceUpdater ${isZero(s.priceUpdater) ? 'none (0x0)' : s.priceUpdater}, expected ${expected.updater}`,
        forMs: 0,
      }),
    )
  const rcpt = s.policy?.protocolFeeConfiguration.protocolFeeRecipient as Address | undefined
  if (expected.treasury && rcpt)
    push(
      conditions.update('treasury', isAddressEqual(rcpt, expected.treasury), {
        title: 'protocol fee recipient is not the expected treasury',
        detail: `recipient ${rcpt}, expected ${expected.treasury} (MONITOR_EXPECTED_TREASURY)`,
        forMs: 0,
        critical: true,
      }),
    )
  return out
}
