// One keeper cycle, with every dependency injected (chain, prices, the indexer's quote list, alerts, clock) so the loop
// is tested with fakes. State lives in memory only; a restart forgets the write history, which is why it starts as if
// it had just written (decide.ts waits a full min gap), and so does a quote seen for the first time. main.ts runs
// `cycle()` every interval.
//
// Every registered quote is priced: ETH and WETH always, plus whatever the indexer lists as registered (confirmed on
// chain before anything is written). Once a day (`dailyAtUtcMin`) every quote off its nearest tick is re-centred; in
// between only a quote past the wide band is written, and the off-centre ones ride along (`recenterBps`). All the
// quotes of a cycle go out in ONE transaction:
// `batchSetQuoteStartTicks` sorted by address with each quote's expected revision (`setQuoteStartTick` for a single
// one). A batch is all-or-nothing on chain, so it is simulated first; a quote that makes it revert is backed off and
// the rest are sent without it.
import type { Address, Hex } from 'viem'
import {
  byAddress,
  ChainRevert,
  FeeTooHigh,
  MAX_BATCH,
  RECEIPT_TIMEOUT_MS,
  type KeeperChain,
  type Snapshot,
  type TickUpdate,
} from './chain.ts'
import type { Policy, QuoteOverride } from './config.ts'
import { decide, type DecideInput, type Decision } from './decide.ts'
import { errText, type Logger } from './log.ts'
import type { PriceResult } from './prices.ts'
import { quoteUsd, type IndexedQuote, type QuoteList, type QuotePrice } from './quotes.ts'

/** The owner may be repricing by hand: give way for a while before trying again. */
export const STALE_BACKOFF_MS = 30 * 60_000
export const MAX_BACKOFF_MS = 60 * 60_000
/** An in-flight transaction the node no longer knows is given up after this long. */
export const DROP_AFTER_MS = 5 * 60_000
/** An in-flight transaction still pending after this long raises an alert. */
export const STUCK_AFTER_MS = 10 * 60_000
/** Skipped cycles in a row (RPC or price trouble) before an alert. */
const SKIPS_BEFORE_ALERT = 3
/** Indexer reads failed in a row before an alert. */
const INDEXER_FAILS_BEFORE_ALERT = 3

const DAY_MS = 86_400_000
const lc = (a: string) => a.toLowerCase() as Address

export interface KeeperSettings {
  /** Always considered, priced at ETH/USD: ETH (0x0) and the deployment's WETH. */
  base: { address: Address; name: string }[]
  /** Only these (lowercase addresses), or every registered quote when unset. */
  only?: Address[]
  /** Never these (lowercase addresses). */
  skip?: Address[]
  /** Keyed by lowercase address. */
  overrides?: Record<string, QuoteOverride>
  policy: Policy
  dryRun: boolean
  minBalanceWei: bigint
  alertCooldownMs: number
  intervalMs: number
  receiptTimeoutMs?: number
  /** false: decide even when this address is not the priceUpdater (the read-only plan). Default true. */
  requireUpdater?: boolean
}

export interface KeeperDeps {
  chain: KeeperChain
  prices: () => Promise<PriceResult>
  /** The indexer's quote list (src/quotes.ts). Unset: only `settings.base`. */
  discover?: () => Promise<QuoteList>
  /** Delivers one alert (main.ts: the webhook). Must not throw. */
  alert: (text: string) => Promise<void>
  log: Logger
  now: () => number
  settings: KeeperSettings
}

export interface QuoteRuntime {
  name: string
  writesMs: number[]
  lastWriteMs: number
  backoffUntilMs: number
  failures: number
  /** USD per unit seen in the previous cycle (the jump check). */
  lastUsd?: number
}

export interface InFlight {
  hash: Hex
  updates: TickUpdate[]
  sentMs: number
}

export type CycleOutcome = 'idle' | 'busy' | 'skipped' | 'done'

export interface CycleDecision {
  quote: string
  address: Address
  price?: QuotePrice
  targetMcapUsd: number
  decision: Decision
  /** In band on its own; re-centred because a transaction went out anyway (`recenterBps`). */
  recentered?: boolean
}

export interface CycleReport {
  outcome: CycleOutcome
  /** This cycle was the scheduled daily re-centre (`dailyAtUtcMin`). */
  daily?: boolean
  decisions: CycleDecision[]
  /** The updates of this cycle's transaction (or of the dry run's simulated one), sorted by address. */
  updates: TickUpdate[]
  sent: Hex[]
}

export interface Keeper {
  cycle(): Promise<CycleReport>
  /** Keyed by lowercase address. */
  readonly quotes: Map<Address, QuoteRuntime>
  inFlight(): InFlight | undefined
  /** Last cycle that completed with fresh chain state (and prices, unless idle/busy): /health reads it. */
  lastCycleOkMs(): number
}

export function createKeeper(deps: KeeperDeps): Keeper {
  const { chain, log, settings: s } = deps
  const startMs = deps.now()
  const base = new Map(s.base.map((q) => [lc(q.address), q.name]))
  const only = s.only ? new Set(s.only.map(lc)) : undefined
  const skip = new Set((s.skip ?? []).map(lc))
  const overrides = new Map(Object.entries(s.overrides ?? {}).map(([k, v]) => [lc(k), v]))
  const quotes = new Map<Address, QuoteRuntime>()
  let listed = new Map<Address, IndexedQuote>()
  let inflight: InFlight | undefined
  let lastOk = startMs
  let notUpdaterAlerted = false
  let skips = 0
  let indexerFails = 0
  const lastAlert = new Map<string, number>()
  const unregisteredLogged = new Set<Address>()
  let cycles = 0
  /** Index of the scheduled daily run (it increments at `dailyAtUtcMin` each UTC day); -Infinity when there is none. */
  const dailyDay = (ms: number) =>
    s.policy.dailyAtUtcMin === null ? Number.NEGATIVE_INFINITY : Math.floor((ms - s.policy.dailyAtUtcMin * 60_000) / DAY_MS)
  // a start past today's run time owes today's run (it may have been down at that time): due once the min gap passed
  let dailyDoneDay = dailyDay(startMs) - 1

  const runtime = (addr: Address, name: string): QuoteRuntime => {
    let q = quotes.get(addr)
    if (!q) {
      // known from the first cycle: wait a full gap from the start; seen later: a full gap from now
      q = { name, writesMs: [], lastWriteMs: cycles === 0 ? startMs : deps.now(), backoffUntilMs: 0, failures: 0 }
      quotes.set(addr, q)
    }
    q.name = name
    return q
  }
  for (const [a, name] of base) if (!skip.has(a) && (!only || only.has(a))) runtime(a, name)

  /** Logged every time; delivered at most once per `alertCooldownMs` per key. */
  async function notify(key: string, text: string, fields: Record<string, unknown> = {}) {
    const now = deps.now()
    const last = lastAlert.get(key)
    const deliver = last === undefined || now - last >= s.alertCooldownMs
    log('alert', { key, text, delivered: deliver, ...fields })
    if (!deliver) return
    lastAlert.set(key, now)
    await deps.alert(`[keeper] ${text}`)
  }

  const backoff = (q: QuoteRuntime, ms: number) => {
    q.backoffUntilMs = deps.now() + ms
  }
  const failBackoff = (q: QuoteRuntime) => {
    q.failures++
    backoff(q, Math.min(s.intervalMs * 2 ** q.failures, MAX_BACKOFF_MS))
  }
  const rt = (a: Address) => quotes.get(lc(a))!
  const names = (us: TickUpdate[]) => us.map((u) => rt(u.quote).name).join(',')

  async function notUpdater(updater: Address) {
    if (notUpdaterAlerted) return
    notUpdaterAlerted = true
    log('idle.not_updater', { keeper: chain.address, priceUpdater: updater })
    // once per episode, not rate-limited: it stays true until the owner acts
    await deps.alert(
      `[keeper] ${chain.address} is not the factory's priceUpdater (${updater}); idle until setPriceUpdater`,
    )
  }

  /** A revert that concerns one quote (`addr`), whether it was sent alone or found in a batch. */
  async function onQuoteRevert(addr: Address, e: ChainRevert) {
    const q = rt(addr)
    switch (e.errorName) {
      case 'StaleQuoteRevision':
        backoff(q, STALE_BACKOFF_MS)
        log('quote.stale_revision', { quote: q.name, backoffMs: STALE_BACKOFF_MS })
        return
      case 'QuoteNotRegistered':
        // unregistered between the read and the call: the next reads show it and leave it alone
        backoff(q, STALE_BACKOFF_MS)
        log('quote.not_registered', { quote: q.name })
        return
      case 'UnauthorizedPriceUpdater':
        // revoked between the read and the call; the next read shows it and goes idle (alerting once there)
        failBackoff(q)
        await notify('unauthorized', `${chain.address} was refused as priceUpdater for ${q.name}`)
        return
      default:
        failBackoff(q)
        await notify(`revert:${addr}:${e.errorName}`, `${q.name}: the start tick update reverts with ${e.errorName}`)
    }
  }

  /** Anything else that failed for the whole transaction. */
  async function onTxError(us: TickUpdate[], e: unknown) {
    if (e instanceof FeeTooHigh) {
      // no backoff: fees fall back on their own, the next cycle tries again
      await notify('fee', `${names(us)}: ${e.message}`)
      return
    }
    if (e instanceof ChainRevert && e.errorName === 'UnauthorizedPriceUpdater') {
      for (const u of us) failBackoff(rt(u.quote))
      await notify('unauthorized', `${chain.address} was refused as priceUpdater`)
      return
    }
    for (const u of us) failBackoff(rt(u.quote))
    await notify(`error:${names(us)}`, `${names(us)}: ${errText(e)}`)
  }

  /** Follows the one in-flight transaction. True while it still blocks new writes. */
  async function followInFlight(): Promise<boolean> {
    if (!inflight) return false
    const f = inflight
    const status = await chain.status(f.hash)
    const ageMs = deps.now() - f.sentMs
    if (status === 'success') {
      log('tx.confirmed', { quotes: names(f.updates), hash: f.hash })
      for (const u of f.updates) rt(u.quote).failures = 0
      inflight = undefined
      return false
    }
    if (status === 'reverted') {
      inflight = undefined
      for (const u of f.updates) failBackoff(rt(u.quote))
      await notify(`reverted:${names(f.updates)}`, `${names(f.updates)}: ${f.hash} reverted`)
      return false
    }
    if (status === 'unknown' && ageMs >= DROP_AFTER_MS) {
      inflight = undefined
      await notify(`dropped:${names(f.updates)}`, `${names(f.updates)}: ${f.hash} was dropped by the node; giving it up`)
      return false
    }
    if (ageMs >= STUCK_AFTER_MS)
      await notify('stuck', `${f.hash} pending for ${Math.round(ageMs / 60_000)} min`)
    return true
  }

  /** Simulates the batch, dropping the quotes that make it revert. Resolves with what passes (maybe nothing). */
  async function simulated(us: TickUpdate[]): Promise<TickUpdate[]> {
    let pending = byAddress(us)
    while (pending.length) {
      try {
        await chain.simulate(pending)
        return pending
      } catch (e) {
        if (!(e instanceof ChainRevert) || e.errorName === 'UnauthorizedPriceUpdater') {
          await onTxError(pending, e)
          return []
        }
        if (pending.length === 1) {
          await onQuoteRevert(pending[0]!.quote, e)
          return []
        }
        const named = e.quote && pending.find((u) => lc(u.quote) === lc(e.quote!))
        if (named) {
          await onQuoteRevert(named.quote, e)
          pending = pending.filter((u) => u !== named)
          continue
        }
        // the error does not say which quote: try each alone, keep the ones that pass
        log('batch.revert', { error: e.errorName, quotes: names(pending), fallback: 'single' })
        const ok: TickUpdate[] = []
        for (const u of pending) {
          try {
            await chain.simulate([u])
            ok.push(u)
          } catch (e1) {
            if (e1 instanceof ChainRevert) await onQuoteRevert(u.quote, e1)
            else {
              await onTxError([u], e1)
            }
          }
        }
        // every one passes alone but not together: give up this cycle rather than loop
        if (ok.length === pending.length) {
          for (const u of ok) failBackoff(rt(u.quote))
          await notify(`batch:${names(ok)}`, `${names(ok)}: batchSetQuoteStartTicks reverts with ${e.errorName}`)
          return []
        }
        pending = ok
      }
    }
    return []
  }

  async function write(
    updates: TickUpdate[],
    decisions: Map<Address, Decision>,
    /** Quotes that only ride along (lowercase): never sent without at least one quote that left its band. */
    riding: Set<Address> = new Set(),
  ): Promise<{ sent: Hex[]; updates: TickUpdate[] }> {
    const us = await simulated(updates)
    if (!us.length) return { sent: [], updates: [] }
    if (us.every((u) => riding.has(lc(u.quote)))) {
      log('recenter.alone', { quotes: names(us), detail: 'every quote that left its band was dropped; nothing sent' })
      return { sent: [], updates: [] }
    }
    const fields = {
      fn: us.length === 1 ? 'setQuoteStartTick' : 'batchSetQuoteStartTicks',
      updates: us.map((u) => {
        const d = decisions.get(lc(u.quote))
        return {
          quote: rt(u.quote).name,
          address: u.quote,
          from: d?.kind === 'update' ? d.fromTick : undefined,
          to: u.tick,
          revision: u.expectedRevision,
          mcapUsd: d?.kind === 'update' ? d.mcapUsd : undefined,
          newMcapUsd: d?.kind === 'update' ? d.newMcapUsd : undefined,
          ...(riding.has(lc(u.quote)) ? { recentered: true } : {}),
        }
      }),
    }
    if (s.dryRun) {
      log('dry_run.would_update', fields)
      return { sent: [], updates: us }
    }
    try {
      const hash = await chain.send(us)
      // counted when sent, whatever happens next: the gap and the daily cap bound transactions, not successes
      const now = deps.now()
      for (const u of us) {
        const q = rt(u.quote)
        q.writesMs.push(now)
        q.writesMs = q.writesMs.filter((t) => t > now - 86_400_000)
        q.lastWriteMs = now
      }
      inflight = { hash, updates: us, sentMs: now }
      log('tx.sent', { ...fields, hash })
      const status = await chain.wait(hash, s.receiptTimeoutMs ?? RECEIPT_TIMEOUT_MS)
      if (status === 'success') {
        inflight = undefined
        for (const u of us) rt(u.quote).failures = 0
        log('tx.confirmed', { quotes: names(us), hash })
      } else if (status === 'reverted') {
        inflight = undefined
        for (const u of us) failBackoff(rt(u.quote))
        await notify(`reverted:${names(us)}`, `${names(us)}: ${hash} reverted`)
      } else {
        log('tx.pending', { quotes: names(us), hash })
      }
      return { sent: [hash], updates: us }
    } catch (e) {
      await onTxError(us, e)
      return { sent: [], updates: [] }
    }
  }

  async function skipped(event: string, detail: string): Promise<CycleReport> {
    skips++
    log(event, { detail, skips })
    if (skips >= SKIPS_BEFORE_ALERT) await notify('skipping', `${skips} cycles skipped in a row: ${detail}`)
    return { outcome: 'skipped', decisions: [], updates: [], sent: [] }
  }

  /** Reads the indexer's list; on failure the last one is kept (its prices count as stale). */
  async function discover(): Promise<{ fresh: boolean; detail?: string }> {
    if (!deps.discover) return { fresh: false, detail: 'no INDEXER_URL' }
    const r = await deps.discover().catch((e): QuoteList => ({ ok: false, detail: errText(e) }))
    if (!r.ok) {
      indexerFails++
      log('indexer.unavailable', { detail: r.detail, fails: indexerFails })
      if (indexerFails >= INDEXER_FAILS_BEFORE_ALERT)
        await notify('indexer', `indexer unavailable ${indexerFails} times in a row: ${r.detail}`)
      return { fresh: false, detail: `indexer unavailable: ${r.detail}` }
    }
    indexerFails = 0
    listed = new Map(r.quotes.map((q) => [lc(q.address), q]))
    if (r.lagS === null) return { fresh: false, detail: 'indexer lag unknown (/lag did not answer)' }
    if (r.lagS > s.policy.maxIndexerLagS)
      return { fresh: false, detail: `indexer is ${r.lagS}s behind (max ${s.policy.maxIndexerLagS}s)` }
    return { fresh: true }
  }

  /** The quotes to read this cycle: base, listed as registered, already known, or asked for; minus skipped. */
  function candidates(): Address[] {
    const out = new Set<Address>([...base.keys(), ...quotes.keys(), ...(only ?? [])])
    for (const [a, q] of listed) if (q.registered) out.add(a)
    return [...out].filter((a) => !skip.has(a) && (!only || only.has(a)))
  }

  async function cycle(): Promise<CycleReport> {
    try {
      return await run()
    } finally {
      cycles++
    }
  }

  async function run(): Promise<CycleReport> {
    const report: CycleReport = { outcome: 'done', decisions: [], updates: [], sent: [] }
    let snap: Snapshot
    let indexer: { fresh: boolean; detail?: string }
    try {
      if (await followInFlight()) {
        lastOk = deps.now()
        skips = 0
        return { ...report, outcome: 'busy' }
      }
      indexer = await discover()
      snap = await chain.read(candidates())
    } catch (e) {
      return skipped('chain.read_failed', errText(e))
    }

    if (snap.balance < s.minBalanceWei && s.requireUpdater !== false)
      await notify('low_balance', `balance ${snap.balance} wei is below ${s.minBalanceWei} wei`, {
        keeper: chain.address,
      })

    if (s.requireUpdater !== false && snap.priceUpdater.toLowerCase() !== chain.address.toLowerCase()) {
      await notUpdater(snap.priceUpdater)
      lastOk = deps.now()
      skips = 0
      return { ...report, outcome: 'idle' }
    }
    if (notUpdaterAlerted) {
      notUpdaterAlerted = false
      log('updater.ok', { keeper: chain.address })
    }

    const price = await deps
      .prices()
      .catch((e): PriceResult => ({ ok: false, reason: 'chainlink_unavailable', detail: errText(e) }))
    if (!price.ok) return skipped('price.skip', `${price.reason}: ${price.detail}`)
    skips = 0

    const nowMs = deps.now()
    // the daily re-centre: every quote to its nearest tick at the target, in one transaction
    const daily = dailyDay(nowMs) > dailyDoneDay
    if (daily) report.daily = true
    const updates: TickUpdate[] = []
    const decisions = new Map<Address, Decision>()
    /** In-band quotes that may ride along with this cycle's transaction: their decide input and report entry. */
    const riders: { addr: Address; quote: Address; name: string; input: DecideInput; entry: CycleDecision }[] = []
    for (const qs of snap.quotes) {
      const addr = lc(qs.address)
      const ix = listed.get(addr)
      const name = base.get(addr) ?? ix?.symbol ?? `${addr.slice(0, 8)}…`
      if (!qs.registered) {
        // the registry changes: an unregistered quote is simply not priced (logged once per episode)
        if (!unregisteredLogged.has(addr)) log('quote.not_registered', { quote: name, address: addr })
        unregisteredLogged.add(addr)
        continue
      }
      unregisteredLogged.delete(addr)
      const q = runtime(addr, name)
      if (q.backoffUntilMs > nowMs) continue
      const ov = overrides.get(addr) ?? {}
      const policy: Policy = {
        ...s.policy,
        ...(ov.targetMcapUsd !== undefined ? { targetMcapUsd: ov.targetMcapUsd } : {}),
        ...(ov.maxStepSpacings !== undefined ? { maxStepSpacings: ov.maxStepSpacings } : {}),
        ...(daily ? { deviationBps: s.policy.recenterBps } : {}),
      }
      const qp = quoteUsd({
        ethUsd: price.ethUsd,
        ethUsdIndexer: price.chainlink,
        ethLike: base.has(addr),
        fixedUsd: ov.fixedUsd,
        indexed: ix,
        indexerFresh: indexer.fresh,
        indexerDetail: indexer.detail,
      })
      const input: DecideInput = {
        nowS: Math.floor(nowMs / 1000),
        ethUsd: price.ethUsd,
        price: qp,
        prevUsd: q.lastUsd,
        quote: qs,
        supply: snap.supply,
        tickSpacing: snap.tickSpacing,
        writesS: q.writesMs.map((t) => Math.floor(t / 1000)),
        lastWriteS: Math.floor(q.lastWriteMs / 1000),
        policy,
      }
      const d = decide(input)
      if (qp.ok) q.lastUsd = qp.usd
      decisions.set(addr, d)
      const entry: CycleDecision = { quote: name, address: addr, price: qp, targetMcapUsd: policy.targetMcapUsd, decision: d }
      report.decisions.push(entry)
      if (!daily && d.kind === 'hold' && d.reason === 'in_band' && d.deviationBps > s.policy.recenterBps)
        riders.push({ addr, quote: qs.address, name, input, entry })
      log('decision', {
        quote: name,
        address: addr,
        ethUsd: price.ethUsd,
        quoteUsd: qp.ok ? qp.usd : undefined,
        priceSource: qp.ok ? qp.source : undefined,
        targetMcapUsd: policy.targetMcapUsd,
        ...(daily ? { daily: true } : {}),
        currentTick: qs.startTick,
        revision: qs.revision,
        ...d, // an update's `tick` is the new one
      })
      if (d.kind === 'refuse') {
        // min_gap is the normal wait after a write or a restart, not an incident
        if (d.reason !== 'min_gap' && d.reason !== 'not_registered')
          await notify(`refuse:${addr}:${d.reason}`, `${name}: refused (${d.reason}) ${d.detail}`)
      } else if (d.kind === 'update') {
        updates.push({ quote: qs.address, tick: d.tick, expectedRevision: d.expectedRevision })
      }
    }
    let written = true
    if (updates.length) {
      // one transaction per cycle; past the factory's batch limit the rest wait for the next cycle
      const batch = byAddress(updates).slice(0, MAX_BATCH)
      // the transaction goes out anyway: quotes that are in band but off centre ride along (same guards, a narrower
      // band), so all quotes are re-centred together instead of each drifting to its own trigger. Only free slots.
      const riding = new Set<Address>()
      for (const rd of riders) {
        if (batch.length >= MAX_BATCH) break
        const d = decide({ ...rd.input, policy: { ...rd.input.policy, deviationBps: s.policy.recenterBps } })
        if (d.kind !== 'update') continue // a guard (gap, cap, jump, same tick) holds it: it is in band anyway
        decisions.set(rd.addr, d)
        rd.entry.decision = d
        rd.entry.recentered = true
        riding.add(rd.addr)
        batch.push({ quote: rd.quote, tick: d.tick, expectedRevision: d.expectedRevision })
        log('decision.recenter', { quote: rd.name, address: rd.addr, ...d })
      }
      const r = await write(byAddress(batch), decisions, riding)
      report.updates = r.updates
      report.sent = r.sent
      // past the batch limit the rest go in the next cycle, still as the daily run
      written = r.updates.length > 0 && updates.length <= MAX_BATCH
    }
    if (daily) {
      // a transient hold (the wait after a start or a write, a jump waiting for its confirmation, a failed or
      // too-expensive transaction) keeps the daily run pending: the next cycle tries again
      const transient = report.decisions.some(
        (d) => d.decision.kind === 'refuse' && (d.decision.reason === 'min_gap' || d.decision.reason === 'price_jump'),
      )
      if (written && !transient) {
        dailyDoneDay = dailyDay(nowMs)
        log('daily.done', { updates: report.updates.length, sent: report.sent })
      } else log('daily.pending', { written, transient })
    }
    lastOk = deps.now()
    return report
  }

  return { cycle, quotes, inFlight: () => inflight, lastCycleOkMs: () => lastOk }
}
