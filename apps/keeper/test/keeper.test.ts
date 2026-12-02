// The loop with fakes: an in-memory chain, a settable price and clock, recorded alerts.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openingMarketCap, startTickForMarketCap } from '@ballast/sdk'
import { FeeTooHigh } from '../src/chain.ts'
import { createKeeper, STALE_BACKOFF_MS, type KeeperSettings } from '../src/keeper.ts'
import { silent } from '../src/log.ts'
import type { PriceResult } from '../src/prices.ts'
import type { QuoteList } from '../src/quotes.ts'
import { ETH, fakeChain, POLICY, quote, revert, type FakeChain } from './helpers.ts'

const T0 = 1_800_000_000_000
const START_TICK = -196_600
/** ETH/USD at which START_TICK opens exactly at the target. */
const IN_BAND = POLICY.targetMcapUsd / openingMarketCap({ startTickToken0Frame: START_TICK }).marketCapInQuote

function rig(
  opts: { chain?: FakeChain; settings?: Partial<KeeperSettings>; discover?: () => Promise<QuoteList> } = {},
) {
  const chain = opts.chain ?? fakeChain({ quotes: [quote({ startTick: START_TICK })] })
  const clock = { now: T0 }
  const alerts: string[] = []
  const price: { result: PriceResult; calls: number } = {
    result: { ok: true, ethUsd: IN_BAND, chainlink: IN_BAND, spot: IN_BAND, rpcHost: 'a', roundAgeS: 1 },
    calls: 0,
  }
  const keeper = createKeeper({
    chain,
    prices: async () => {
      price.calls++
      return price.result
    },
    alert: async (t) => void alerts.push(t),
    log: silent,
    now: () => clock.now,
    discover: opts.discover,
    settings: {
      base: [{ address: ETH, name: 'ETH' }],
      policy: POLICY,
      dryRun: false,
      minBalanceWei: 10n ** 15n,
      alertCooldownMs: 6 * 3600_000,
      intervalMs: 300_000,
      ...opts.settings,
    },
  })
  const setEth = (ethUsd: number) => {
    price.result = { ok: true, ethUsd, chainlink: ethUsd, spot: ethUsd, rpcHost: 'a', roundAgeS: 1 }
  }
  const advance = (ms: number) => {
    clock.now += ms
  }
  return { chain, clock, alerts, price, keeper, setEth, advance }
}

const MOVED = IN_BAND * 1.1
const MIN_GAP_MS = POLICY.minGapS * 1000

test('in band: nothing is sent', async () => {
  const r = rig()
  r.advance(MIN_GAP_MS)
  const rep = await r.keeper.cycle()
  assert.equal(rep.outcome, 'done')
  assert.equal(rep.decisions[0]!.decision.kind, 'hold')
  assert.equal(r.chain.simulated.length + r.chain.sentTx.length, 0)
  assert.deepEqual(r.alerts, [])
})

test('not the updater: idle, one alert over many cycles, no price reads, no writes', async () => {
  const r = rig()
  r.chain.snap.priceUpdater = '0x000000000000000000000000000000000000dEaD'
  r.setEth(MOVED)
  r.advance(MIN_GAP_MS)
  for (let i = 0; i < 5; i++) {
    assert.equal((await r.keeper.cycle()).outcome, 'idle')
    r.advance(24 * 3600_000)
  }
  assert.equal(r.alerts.length, 1)
  assert.match(r.alerts[0]!, /not the factory's priceUpdater/)
  assert.equal(r.price.calls, 0)
  assert.equal(r.chain.simulated.length + r.chain.sentTx.length, 0)
  // the owner makes it the updater: it works, and a later revocation alerts again (a new episode)
  r.chain.snap.priceUpdater = r.chain.address
  assert.equal((await r.keeper.cycle()).sent.length, 1)
  r.chain.snap.priceUpdater = '0x000000000000000000000000000000000000dEaD'
  await r.keeper.cycle()
  assert.equal(r.alerts.length, 2)
})

test('a moved price: exactly one setQuoteStartTick with the nearest tick and the read revision', async () => {
  const r = rig()
  r.setEth(MOVED)
  r.advance(MIN_GAP_MS)
  const rep = await r.keeper.cycle()
  assert.equal(rep.sent.length, 1)
  assert.equal(r.chain.sentTx.length, 1)
  const u = r.chain.sentTx[0]!
  assert.equal(u.quote, ETH)
  assert.equal(u.tick, startTickForMarketCap({ marketCapUsd: POLICY.targetMcapUsd, quoteUsd: MOVED }))
  assert.equal(u.expectedRevision, 3n)
  assert.equal(r.keeper.inFlight(), undefined)
  // right after: the gap holds the next write back even if the price moves again
  r.setEth(MOVED * 1.1)
  r.advance(300_000)
  const next = await r.keeper.cycle()
  assert.equal(next.decisions[0]!.decision.kind, 'refuse')
  assert.equal(r.chain.sentTx.length, 1)
  assert.deepEqual(r.alerts, [], 'min_gap is not an incident')
})

test('after a (re)start the first write waits a full min gap', async () => {
  const r = rig()
  r.setEth(MOVED)
  await r.keeper.cycle()
  r.advance(MIN_GAP_MS - 1000)
  await r.keeper.cycle()
  assert.equal(r.chain.sentTx.length, 0)
  r.advance(1000)
  await r.keeper.cycle()
  assert.equal(r.chain.sentTx.length, 1)
})

test('dry run: decides and simulates, never sends', async () => {
  const r = rig({ settings: { dryRun: true } })
  r.setEth(MOVED)
  r.advance(MIN_GAP_MS)
  for (let i = 0; i < 4; i++) {
    const rep = await r.keeper.cycle()
    assert.equal(rep.decisions[0]!.decision.kind, 'update')
    assert.deepEqual(rep.sent, [])
    r.advance(MIN_GAP_MS)
  }
  assert.equal(r.chain.sentTx.length, 0)
  assert.equal(r.chain.simulated.length, 4)
})

test('stale revision: 30 min backoff for that quote', async () => {
  const r = rig()
  r.setEth(MOVED)
  r.advance(MIN_GAP_MS)
  r.chain.simulateError = revert('StaleQuoteRevision')
  await r.keeper.cycle()
  assert.equal(r.chain.simulated.length, 1)
  assert.equal(r.keeper.quotes.get(ETH)!.backoffUntilMs, r.clock.now + STALE_BACKOFF_MS)
  r.chain.simulateError = undefined
  r.advance(STALE_BACKOFF_MS - 1000)
  await r.keeper.cycle()
  assert.equal(r.chain.simulated.length, 1, 'still backing off')
  r.advance(1000)
  await r.keeper.cycle()
  assert.equal(r.chain.simulated.length, 2)
  assert.equal(r.chain.sentTx.length, 1)
  assert.deepEqual(r.alerts, [], 'the owner repricing by hand is not an incident')
})

test('QuoteNotRegistered backs the quote off quietly; UnauthorizedPriceUpdater alerts once', async () => {
  const r = rig()
  r.setEth(MOVED)
  r.advance(MIN_GAP_MS)
  r.chain.simulateError = revert('QuoteNotRegistered')
  await r.keeper.cycle()
  assert.equal(r.keeper.quotes.get(ETH)!.backoffUntilMs, r.clock.now + STALE_BACKOFF_MS)
  r.advance(MIN_GAP_MS)
  await r.keeper.cycle()
  assert.equal(r.chain.simulated.length, 1)
  assert.equal(r.alerts.length, 0, 'the registry changing is not an incident')

  const u = rig()
  u.setEth(MOVED)
  u.advance(MIN_GAP_MS)
  u.chain.simulateError = revert('UnauthorizedPriceUpdater')
  await u.keeper.cycle()
  await u.keeper.cycle()
  assert.equal(u.alerts.length, 1)
  assert.equal(u.chain.sentTx.length, 0)
})

test('an unregistered quote read from the chain is left alone, without a transaction or an alert', async () => {
  const r = rig({ chain: fakeChain({ quotes: [quote({ registered: false })] }) })
  r.setEth(MOVED)
  r.advance(MIN_GAP_MS)
  const rep = await r.keeper.cycle()
  assert.deepEqual(rep.decisions, [])
  assert.equal(r.chain.simulated.length, 0)
  assert.equal(r.alerts.length, 0)
  // registered again later: priced again
  r.chain.snap.quotes[0]!.registered = true
  r.chain.snap.quotes[0]!.decimals = 18
  r.chain.snap.quotes[0]!.startTick = START_TICK
  r.advance(300_000)
  assert.equal((await r.keeper.cycle()).sent.length, 1)
})

test('fee above the cap: nothing sent, alert, retried next cycle', async () => {
  const r = rig()
  r.setEth(MOVED)
  r.advance(MIN_GAP_MS)
  const send = r.chain.send
  r.chain.send = async () => {
    throw new FeeTooHigh('maxFeePerGas 5 gwei above the cap')
  }
  await r.keeper.cycle()
  assert.equal(r.alerts.length, 1)
  r.chain.send = send
  r.advance(300_000)
  await r.keeper.cycle()
  assert.equal(r.chain.sentTx.length, 1)
})

test('one transaction in flight: a pending receipt blocks the next cycles until it lands', async () => {
  const r = rig()
  r.chain.waitStatus = 'pending'
  r.setEth(MOVED)
  r.advance(MIN_GAP_MS)
  const first = await r.keeper.cycle()
  assert.equal(first.sent.length, 1)
  const hash = first.sent[0]!
  r.chain.statusOf.set(hash, 'pending')
  assert.ok(r.keeper.inFlight())
  r.advance(MIN_GAP_MS * 2)
  const reads = r.chain.reads
  assert.equal((await r.keeper.cycle()).outcome, 'busy')
  assert.equal(r.chain.reads, reads, 'no new decision while a transaction is in flight')
  assert.equal(r.chain.sentTx.length, 1)
  // mined: the fake chain moves, the next cycle reads it and holds
  r.chain.statusOf.set(hash, 'success')
  const q = r.chain.snap.quotes[0]!
  q.startTick = r.chain.sentTx[0]!.tick
  q.revision++
  assert.equal((await r.keeper.cycle()).decisions[0]!.decision.kind, 'hold')
  assert.equal(r.keeper.inFlight(), undefined)
})

test('low balance: alerted at most once per cooldown', async () => {
  const r = rig()
  r.chain.snap.balance = 10n ** 14n
  r.advance(MIN_GAP_MS)
  for (let i = 0; i < 10; i++) {
    await r.keeper.cycle()
    r.advance(300_000) // 10 cycles = 50 min, well inside the 6 h cooldown
  }
  assert.equal(r.alerts.filter((a) => a.includes('balance')).length, 1)
  r.advance(6 * 3600_000)
  await r.keeper.cycle()
  assert.equal(r.alerts.filter((a) => a.includes('balance')).length, 2)
  r.chain.snap.balance = 10n ** 18n
  r.advance(7 * 3600_000)
  await r.keeper.cycle()
  assert.equal(r.alerts.filter((a) => a.includes('balance')).length, 2, 'no alert once funded')
})

test('price or RPC trouble: the cycle is skipped, health is not refreshed, alert after three in a row', async () => {
  const r = rig()
  r.advance(MIN_GAP_MS)
  await r.keeper.cycle()
  const ok = r.keeper.lastCycleOkMs()
  r.price.result = { ok: false, reason: 'disagree', detail: 'chainlink 3000 vs spot 3300' }
  for (let i = 0; i < 2; i++) {
    r.advance(300_000)
    assert.equal((await r.keeper.cycle()).outcome, 'skipped')
  }
  assert.equal(r.alerts.length, 0)
  r.chain.readError = new Error('fetch failed https://rpc.example/secret-key')
  r.advance(300_000)
  assert.equal((await r.keeper.cycle()).outcome, 'skipped')
  assert.equal(r.alerts.length, 1)
  assert.ok(!r.alerts[0]!.includes('secret-key'), 'RPC URLs are reduced to their host')
  assert.equal(r.keeper.lastCycleOkMs(), ok)
  assert.equal(r.chain.sentTx.length, 0)
})

test('a refusal (step too large) alerts, rate-limited, and never sends', async () => {
  const r = rig()
  r.setEth(IN_BAND * 2) // ~35 spacings away
  r.advance(MIN_GAP_MS)
  for (let i = 0; i < 5; i++) {
    const rep = await r.keeper.cycle()
    assert.equal(rep.decisions[0]!.decision.kind, 'refuse')
    r.advance(300_000)
  }
  assert.equal(r.alerts.length, 1)
  assert.match(r.alerts[0]!, /step_too_large/)
  assert.equal(r.chain.simulated.length + r.chain.sentTx.length, 0)
})
