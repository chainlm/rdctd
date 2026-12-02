// Every registered quote: discovery through the indexer, confirmation on chain, one batched write.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { startTickForMarketCap } from '@ballast/sdk'
import type { Address } from 'viem'
import { createKeeper, STALE_BACKOFF_MS, type KeeperSettings } from '../src/keeper.ts'
import { silent } from '../src/log.ts'
import type { PriceResult } from '../src/prices.ts'
import type { IndexedQuote, QuoteList } from '../src/quotes.ts'
import { ETH, fakeChain, POLICY, quote, revert } from './helpers.ts'

const USDC = '0x0491d01b7baa35acfd321ba73a2d4c713fae3865' as Address
const BALLAST = '0x27c2c223aa4febd40ccc9c63f7e2ccc3bd92cccc' as Address
const OTHER = '0x1234567890123456789012345678901234567890' as Address
const T0 = 1_800_000_000_000
const GAP = POLICY.minGapS * 1000
const TARGET = POLICY.targetMcapUsd

const tickAt = (usd: number, decimals = 18, target = TARGET) =>
  startTickForMarketCap({ marketCapUsd: target, quoteUsd: usd, quoteDecimals: decimals })
const ethPer = (usd: number, ethUsd: number) => BigInt(Math.round((usd / ethUsd) * 1e18))

function rig(settings: Partial<KeeperSettings> = {}) {
  const chain = fakeChain({
    quotes: [
      quote({ address: ETH, startTick: tickAt(2000), revision: 3n }),
      quote({ address: USDC, decimals: 6, startTick: tickAt(1, 6), revision: 1n }),
      quote({ address: BALLAST, startTick: tickAt(1e-5), revision: 5n }),
    ],
  })
  const clock = { now: T0 }
  const alerts: string[] = []
  const state = {
    ethUsd: 2000,
    usd: { [USDC]: 1, [BALLAST]: 1e-5 } as Record<string, number>,
    extra: [] as IndexedQuote[],
    indexer: 'up' as 'up' | 'down',
    lagS: 3 as number | null,
    discoverCalls: 0,
  }
  const discover = async (): Promise<QuoteList> => {
    state.discoverCalls++
    if (state.indexer === 'down') return { ok: false, detail: 'fetch failed' }
    const row = (address: Address, symbol: string): IndexedQuote => ({
      address,
      symbol,
      registered: true,
      ethPerUnitWei: ethPer(state.usd[address]!, state.ethUsd),
    })
    return { ok: true, quotes: [row(USDC, 'USDC'), row(BALLAST, 'BALLAST'), ...state.extra], lagS: state.lagS }
  }
  const keeper = createKeeper({
    chain,
    prices: async (): Promise<PriceResult> => ({
      ok: true,
      ethUsd: state.ethUsd,
      chainlink: state.ethUsd,
      spot: state.ethUsd,
      rpcHost: 'a',
      roundAgeS: 1,
    }),
    discover,
    alert: async (t) => void alerts.push(t),
    log: silent,
    now: () => clock.now,
    settings: {
      base: [{ address: ETH, name: 'ETH' }],
      policy: POLICY,
      dryRun: false,
      minBalanceWei: 10n ** 15n,
      alertCooldownMs: 6 * 3600_000,
      intervalMs: 300_000,
      ...settings,
    },
  })
  return {
    chain,
    clock,
    alerts,
    state,
    keeper,
    advance: (ms: number) => void (clock.now += ms),
  }
}

/** Two cycles: the first sees the start prices (the jump check's reference), the second, a gap later, decides. */
async function settle(r: ReturnType<typeof rig>, move: () => void) {
  await r.keeper.cycle()
  move()
  r.advance(GAP)
  return r.keeper.cycle()
}

test('in band everywhere: discovery, chain reads for all three, nothing sent', async () => {
  const r = rig()
  r.advance(GAP)
  const rep = await r.keeper.cycle()
  assert.deepEqual(
    rep.decisions.map((d) => [d.quote, d.decision.kind]),
    [
      ['ETH', 'hold'],
      ['USDC', 'hold'],
      ['BALLAST', 'hold'],
    ],
  )
  assert.equal(r.chain.simulated.length, 0)
  assert.deepEqual(r.alerts, [])
})

test('several drifted quotes: ONE batch, sorted by address, each with its read revision and its own tick', async () => {
  const r = rig()
  // ETH +10%, BALLAST +10% in dollars; USDC stays a dollar
  const rep = await settle(r, () => {
    r.state.ethUsd = 2200
    r.state.usd[BALLAST] = 1.1e-5
  })
  assert.equal(r.chain.sentBatches.length, 1)
  const batch = r.chain.sentBatches[0]!
  assert.deepEqual(
    batch.map((u) => u.quote),
    [ETH, BALLAST],
    'USDC is still in band; the rest is sorted ascending',
  )
  assert.deepEqual(
    batch.map((u) => u.expectedRevision),
    [3n, 5n],
  )
  assert.equal(batch[0]!.tick, tickAt(2200))
  assert.equal(batch[1]!.tick, tickAt(1e-5 * 1.1))
  assert.deepEqual(rep.updates, batch)
  assert.equal(rep.sent.length, 1)
  // the fake factory moved: the next cycle holds everywhere
  r.advance(GAP)
  const next = await r.keeper.cycle()
  assert.ok(next.decisions.every((d) => d.decision.kind === 'hold'))
})

test('sorting is by uint160, not by discovery order', async () => {
  const r = rig()
  r.chain.snap.quotes.push(quote({ address: OTHER, startTick: tickAt(3e-4), revision: 9n }))
  r.state.usd[OTHER] = 3e-4
  r.state.extra = [{ address: OTHER, symbol: 'OTH', registered: true, ethPerUnitWei: ethPer(3e-4, 2000) }]
  await settle(r, () => {
    r.state.ethUsd = 2200
    r.state.usd[BALLAST] = 1.1e-5
    // OTHER's price is fixed in ETH: +10% in dollars with ETH
    r.state.extra = [{ address: OTHER, symbol: 'OTH', registered: true, ethPerUnitWei: ethPer(3e-4, 2000) }]
  })
  const batch = r.chain.sentBatches[0]!
  assert.deepEqual(
    batch.map((u) => u.quote),
    [ETH, OTHER, BALLAST],
  )
  for (let i = 1; i < batch.length; i++) assert.ok(BigInt(batch[i - 1]!.quote) < BigInt(batch[i]!.quote))
})

test('a single drifted quote is a plain one-quote write', async () => {
  const r = rig()
  await settle(r, () => {
    r.state.usd[BALLAST] = 1.15e-5
  })
  assert.equal(r.chain.sentBatches.length, 1)
  assert.deepEqual(r.chain.sentBatches[0], [{ quote: BALLAST, tick: tickAt(1.15e-5), expectedRevision: 5n }])
})

test('a stale revision named in the batch revert: that quote backs off, the rest go out in one transaction', async () => {
  const r = rig()
  r.chain.simulateError = (us) => (us.some((u) => u.quote === BALLAST) ? revert('StaleQuoteRevision', BALLAST) : undefined)
  await settle(r, () => {
    r.state.ethUsd = 2200
    r.state.usd[BALLAST] = 1.1e-5
    r.state.usd[USDC] = 1.05 // a depeg, for the test's sake
  })
  assert.equal(r.chain.simulated.length, 2)
  assert.deepEqual(r.chain.sentBatches.map((b) => b.map((u) => u.quote)), [[ETH, USDC]])
  assert.equal(r.keeper.quotes.get(BALLAST)!.backoffUntilMs, r.clock.now + STALE_BACKOFF_MS)
  assert.deepEqual(r.alerts, [])
})

test('a batch revert that names no quote: each is tried alone, the failing one backs off, the rest are sent', async () => {
  const r = rig()
  r.chain.simulateError = (us) =>
    us.some((u) => u.quote === USDC) ? revert('MisalignedStartTick') : undefined
  await settle(r, () => {
    r.state.ethUsd = 2200
    r.state.usd[BALLAST] = 1.1e-5
    r.state.usd[USDC] = 1.05
  })
  // the batch of three, then each alone, then the two good ones together
  assert.equal(r.chain.simulated.length, 5)
  assert.deepEqual(r.chain.sentBatches.map((b) => b.map((u) => u.quote)), [[ETH, BALLAST]])
  assert.ok(r.keeper.quotes.get(USDC)!.backoffUntilMs > r.clock.now)
  assert.equal(r.alerts.length, 1)
  assert.match(r.alerts[0]!, /USDC.*MisalignedStartTick/)
})

test('indexer down: ETH is still kept current, indexer-priced quotes are refused as stale', async () => {
  const r = rig()
  const rep = await settle(r, () => {
    r.state.ethUsd = 2200
    r.state.indexer = 'down'
  })
  assert.deepEqual(r.chain.sentBatches, [[{ quote: ETH, tick: tickAt(2200), expectedRevision: 3n }]])
  const ballast = rep.decisions.find((d) => d.quote === 'BALLAST')!
  assert.equal(ballast.decision.kind === 'refuse' && ballast.decision.reason, 'stale_price')
  // three failed reads in a row: an alert
  r.advance(GAP)
  await r.keeper.cycle()
  r.advance(GAP)
  await r.keeper.cycle()
  assert.ok(r.alerts.some((a) => /indexer unavailable 3 times/.test(a)))
})

test('indexer lagging: its prices are stale; a fixedUsd override needs no indexer', async () => {
  const r = rig({ overrides: { [USDC]: { fixedUsd: 1.05 } } })
  const rep = await settle(r, () => {
    r.state.lagS = 5000
    r.state.usd[BALLAST] = 1.2e-5
  })
  const kinds = Object.fromEntries(rep.decisions.map((d) => [d.quote, d.decision]))
  assert.equal(kinds.BALLAST!.kind === 'refuse' && kinds.BALLAST!.reason, 'stale_price')
  assert.equal(kinds.USDC!.kind, 'update')
  assert.deepEqual(r.chain.sentBatches.map((b) => b.map((u) => u.quote)), [[USDC]])
  assert.equal(r.chain.sentBatches[0]![0]!.tick, tickAt(1.05, 6))
})

test('no price source: refused with one alert per cooldown, the others are still written', async () => {
  const r = rig()
  r.chain.snap.quotes.push(quote({ address: OTHER, startTick: -100_000, revision: 1n }))
  r.state.extra = [{ address: OTHER, symbol: 'NOPRICE', registered: true, ethPerUnitWei: 0n }]
  await settle(r, () => {
    r.state.ethUsd = 2200
    r.state.usd[BALLAST] = 1.1e-5
  })
  assert.deepEqual(r.chain.sentBatches.map((b) => b.map((u) => u.quote)), [[ETH, BALLAST]])
  for (let i = 0; i < 5; i++) {
    r.advance(300_000)
    await r.keeper.cycle()
  }
  assert.equal(r.alerts.filter((a) => /NOPRICE.*no_price_source/.test(a)).length, 1)
})

test('the chain has the last word: listed as registered but not registered on chain is never written', async () => {
  const r = rig()
  r.state.extra = [{ address: OTHER, symbol: 'GHOST', registered: true, ethPerUnitWei: 10n ** 15n }]
  const rep = await settle(r, () => {
    r.state.ethUsd = 2200
  })
  assert.ok(!rep.decisions.some((d) => d.quote === 'GHOST'))
  assert.ok(!r.chain.sentTx.some((u) => u.quote === OTHER))
  assert.deepEqual(r.alerts, [])
})

test('skip list and only list', async () => {
  const skip = rig({ skip: [BALLAST] })
  await settle(skip, () => {
    skip.state.ethUsd = 2200
    skip.state.usd[BALLAST] = 1.1e-5
  })
  assert.ok(!skip.chain.simulated.flat().some((u) => u.quote === BALLAST))
  assert.deepEqual(skip.chain.sentBatches.map((b) => b.map((u) => u.quote)), [[ETH]])
  const only = rig({ only: [BALLAST] })
  const rep = await settle(only, () => {
    only.state.ethUsd = 2200
    only.state.usd[BALLAST] = 1.1e-5
  })
  assert.deepEqual(rep.decisions.map((d) => d.quote), ['BALLAST'])
  assert.deepEqual(only.chain.sentBatches.map((b) => b.map((u) => u.quote)), [[BALLAST]])
})

test('per-quote target: one quote opens at its own market cap', async () => {
  const r = rig({ overrides: { [BALLAST]: { targetMcapUsd: 4800 } } })
  r.advance(GAP)
  const rep = await r.keeper.cycle()
  const b = rep.decisions.find((d) => d.quote === 'BALLAST')!
  assert.equal(b.targetMcapUsd, 4800)
  assert.equal(b.decision.kind, 'update')
  assert.deepEqual(r.chain.sentBatches, [[{ quote: BALLAST, tick: tickAt(1e-5, 18, 4800), expectedRevision: 5n }]])
})

test('a quote registered later waits a full gap before its first write', async () => {
  const r = rig()
  r.advance(GAP)
  await r.keeper.cycle()
  // registered now, its tick far from today's price
  r.chain.snap.quotes.push(quote({ address: OTHER, startTick: tickAt(2e-4), revision: 1n }))
  r.state.extra = [{ address: OTHER, symbol: 'NEW', registered: true, ethPerUnitWei: ethPer(2.2e-4, 2000) }]
  r.advance(300_000)
  const first = await r.keeper.cycle()
  const d = first.decisions.find((x) => x.quote === 'NEW')!
  assert.equal(d.decision.kind === 'refuse' && d.decision.reason, 'min_gap')
  r.advance(GAP)
  await r.keeper.cycle()
  assert.deepEqual(r.chain.sentBatches.map((b) => b.map((u) => u.quote)), [[OTHER]])
})

test('an implausible jump is refused once and written when the next cycle confirms it', async () => {
  const r = rig()
  const rep = await settle(r, () => {
    r.state.usd[BALLAST] = 1.21e-5
  })
  const b = rep.decisions.find((d) => d.quote === 'BALLAST')!
  assert.equal(b.decision.kind === 'refuse' && b.decision.reason, 'price_jump')
  assert.equal(r.chain.sentBatches.length, 0)
  r.advance(300_000)
  await r.keeper.cycle()
  assert.deepEqual(r.chain.sentBatches, [[{ quote: BALLAST, tick: tickAt(1.21e-5), expectedRevision: 5n }]])
})

test('dry run with several quotes: one batch simulated, nothing sent', async () => {
  const r = rig({ dryRun: true })
  const rep = await settle(r, () => {
    r.state.ethUsd = 2200
    r.state.usd[BALLAST] = 1.1e-5
  })
  assert.equal(r.chain.sentBatches.length, 0)
  assert.deepEqual(r.chain.simulated.at(-1)!.map((u) => u.quote), [ETH, BALLAST])
  assert.deepEqual(rep.updates.map((u) => u.quote), [ETH, BALLAST])
  assert.deepEqual(rep.sent, [])
})
