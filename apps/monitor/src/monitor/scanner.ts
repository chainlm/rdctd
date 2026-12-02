// The on-chain side: getLogs over block ranges from a persisted cursor, one alert per transaction with admin
// events. The cursor moves past a transaction only once its alert is delivered (or deliberately dropped), and is
// saved each time, so a restart neither misses nor repeats one.
import type { LaunchpadDeployment } from '@ballast/sdk'
import { getAddress } from 'viem'
import { hourlyCap, type Logger, type Sink } from './alerts.ts'
import type { ChainReader } from './chain.ts'
import {
  adminOnly,
  contractMap,
  decodeLog,
  groupByTx,
  TOPICS,
  type ChainEvent,
  type TxGroup,
} from './events.ts'
import { formatTx, tokensNamed, txLink, type FormatContext } from './format.ts'
import type { MonitorState, StateStore } from './state.ts'

/** A transaction whose alert failed this many times in a row is skipped (logged), so one bad message cannot stall
 *  the cursor forever. With a 60 s poll that is ~5 minutes of retries. */
export const MAX_DELIVERY_FAILURES = 5

/** A provider's "block range too large" refusal (Nodit: -32604; others say it in words). */
export function isRangeError(e: unknown): boolean {
  let x = e as { code?: unknown; message?: unknown; details?: unknown; cause?: unknown } | undefined
  for (let depth = 0; x && depth < 8; depth++, x = x.cause as typeof x) {
    if (x.code === -32604) return true
    const text = `${typeof x.message === 'string' ? x.message : ''} ${typeof x.details === 'string' ? x.details : ''}`
    if (
      /block range|range (is )?too (large|wide)|exceeds? the allowed|too many blocks|query returned more than/i.test(
        text,
      )
    )
      return true
  }
  return false
}

export interface ScannerDeps {
  chain: ChainReader
  store: StateStore
  sink: Sink
  log: Logger
  deployment: LaunchpadDeployment
  ctx: Omit<FormatContext, 'tokens'>
  confirmations: number
  /** Blocks per eth_getLogs (some RPC plans allow only ~10); halved for this process on a "range too large". */
  maxBlockRange: number
  maxRangesPerPoll: number
  fromBlock?: bigint
  watchDividends: boolean
  maxAlertsPerHour: number
  now?: () => number
}

export interface PollResult {
  head: bigint
  /** Last block fully scanned. */
  scannedTo: bigint
  alerts: number
  /** More blocks wait (catching up after downtime). */
  behind: boolean
  /** Stopped on a failed delivery; the next poll retries it. */
  held: boolean
}

export function createScanner(deps: ScannerDeps) {
  const contracts = contractMap(deps.deployment)
  const fixed = [...contracts.keys()].map((a) => getAddress(a))
  const fixedTopics = [
    ...new Set([...TOPICS.factory, ...TOPICS.hook, ...(contracts.size > 2 ? TOPICS.dojangGate : [])]),
  ]
  const cap = hourlyCap(deps.maxAlertsPerHour, deps.now)
  let state: MonitorState | undefined
  let span = BigInt(Math.max(1, Math.floor(deps.maxBlockRange)))

  async function init(safe: bigint): Promise<MonitorState> {
    const loaded = await deps.store.load()
    if (loaded) {
      deps.log('monitor.cursor', { next: loaded.next, done: loaded.done ?? null })
      return loaded
    }
    const next = deps.fromBlock ?? safe + 1n
    // the settings as they were just before the first scanned block (falls back to now on a node without history)
    const snapshot = await deps.chain
      .snapshot(next - 1n)
      .catch(() => deps.chain.snapshot())
      .catch(() => ({}))
    const s: MonitorState = { next, snapshot }
    await deps.store.save(s)
    deps.log('monitor.cursor', { next, fresh: true })
    return s
  }

  /** One eth_getLogs per range: with the dividend trackers watched, by topic only (their addresses are not known
   *  up front) and the fixed contracts picked out here; otherwise filtered to the fixed contracts. */
  async function eventsIn(from: bigint, to: bigint): Promise<ChainEvent[]> {
    const logs = deps.watchDividends
      ? await deps.chain.logs({ from, to, topics: [...fixedTopics, ...TOPICS.dividend] })
      : await deps.chain.logs({ from, to, addresses: fixed, topics: fixedTopics })
    const out: ChainEvent[] = []
    for (const l of logs) {
      if (contracts.has(l.address.toLowerCase())) {
        const e = decodeLog(l, contracts)
        if (e) out.push(e)
        continue
      }
      const e = decodeLog(l, contracts, true)
      // the same event signatures exist elsewhere on the chain: only the launchpad's own trackers count
      if (e && (await deps.chain.isDividend(e.address))) out.push(e)
    }
    // `Launched` comes along with the factory's logs; it is needed only next to a dividend tracker's own set-up
    return out
  }

  const alreadyDone = (s: MonitorState, g: TxGroup) =>
    !!s.done &&
    (g.blockNumber < s.done.block || (g.blockNumber === s.done.block && g.lastLogIndex <= s.done.logIndex))

  async function poll(): Promise<PollResult> {
    const head = await deps.chain.head()
    const safe = head - BigInt(deps.confirmations)
    state ??= await init(safe)
    const s = state
    let alerts = 0
    const suppressed: TxGroup[] = []
    const summary = async () => {
      if (!suppressed.length) return
      const first = suppressed[0]!
      const ok = await deps.sink.send({
        key: `suppressed:${first.blockNumber}`,
        severity: 'warning',
        text:
          `${deps.ctx.network}: ${suppressed.length} more owner transaction(s) in blocks ${first.blockNumber}–${suppressed.at(-1)!.blockNumber} ` +
          `not sent (hourly cap ${deps.maxAlertsPerHour}); each is in the xbot log as monitor.event. First: ${txLink(first.txHash, deps.ctx as FormatContext)}`,
      })
      if (ok) alerts++
      suppressed.length = 0
    }
    for (let i = 0; i < deps.maxRangesPerPoll && s.next <= safe; i++) {
      const from = s.next
      const to = from + span - 1n < safe ? from + span - 1n : safe
      let events: ChainEvent[]
      try {
        events = await eventsIn(from, to)
      } catch (e) {
        if (!isRangeError(e) || span === 1n) throw e
        span = span / 2n > 1n ? span / 2n : 1n
        deps.log('monitor.range_shrunk', { blocks: Number(span) })
        continue
      }
      const groups = adminOnly(groupByTx(events))
      for (const g of groups) {
        if (alreadyDone(s, g)) continue
        const tokens = new Map<string, { symbol: string; decimals: number }>()
        for (const t of tokensNamed(g, deps.ctx.weth)) {
          const info = await deps.chain.token(t)
          if (info) tokens.set(t.toLowerCase(), info)
        }
        const sender = await deps.chain.sender(g.txHash).catch(() => undefined)
        const { alert, snapshot } = formatTx(g, s.snapshot, sender, { ...deps.ctx, tokens })
        deps.log('monitor.event', {
          tx: g.txHash,
          block: g.blockNumber,
          events: g.events.map((e) => `${e.contract}.${e.name}`),
          from: sender?.from ?? null,
          severity: alert.severity,
        })
        if (alert.severity === 'critical' || cap.take()) {
          if (!(await deps.sink.send(alert))) {
            s.failures = (s.failures ?? 0) + 1
            if (s.failures < MAX_DELIVERY_FAILURES) {
              await deps.store.save(s)
              await summary()
              return { head, scannedTo: s.next - 1n, alerts, behind: true, held: true }
            }
            deps.log('monitor.alert_dropped', { tx: g.txHash, failures: s.failures })
          } else alerts++
        } else suppressed.push(g)
        s.snapshot = snapshot
        s.done = { block: g.blockNumber, logIndex: g.lastLogIndex }
        s.failures = undefined
        await deps.store.save(s)
      }
      s.next = to + 1n
      s.done = undefined
      s.failures = undefined
      await deps.store.save(s)
    }
    await summary()
    return { head, scannedTo: s.next - 1n, alerts, behind: s.next <= safe, held: false }
  }

  return {
    poll,
    state: () => state,
  }
}
