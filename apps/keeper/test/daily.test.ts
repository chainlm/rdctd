// The default schedule: one daily re-centre (every quote to its nearest tick at the target, one transaction), a wide
// band between runs, and the ride-along of off-centre quotes whenever a transaction goes out anyway.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { startTickForMarketCap } from '@ballast/sdk'
import type { Address } from 'viem'
import { FeeTooHigh } from '../src/chain.ts'
import { loadConfig, type Policy } from '../src/config.ts'
import { createKeeper, type KeeperSettings } from '../src/keeper.ts'
import { silent } from '../src/log.ts'
import type { PriceResult } from '../src/prices.ts'
import type { IndexedQuote, QuoteList } from '../src/quotes.ts'
import { DEFAULT_POLICY, ETH, fakeChain, quote, revert } from './helpers.ts'

const USDC = '0x0491d01b7baa35acfd321ba73a2d4c713fae3865' as Address
const BALLAST = '0x27c2c223aa4febd40ccc9c63f7e2ccc3bd92cccc' as Address
/** 2027-01-15 08:00 UTC. */
const T0 = 1_800_000_000_000
const DAY = 86_400_000
const GAP = DEFAULT_POLICY.minGapS * 1000
const TARGET = DEFAULT_POLICY.targetMcapUsd
/** The defaults with a 10% band between runs: the band and ride-along cases need a band a test can cross (the
 *  default 50% band leaves the daily run as the only write). */
const BANDED: Policy = { ...DEFAULT_POLICY, deviationBps: 1_000 }

const tickAt = (usd: number, decimals = 18) =>
  startTickForMarketCap({ marketCapUsd: TARGET, quoteUsd: usd, quoteDecimals: decimals })
const ethPer = (usd: number, ethUsd: number) => BigInt(Math.round((usd / ethUsd) * 1e18))
/** The first moment at or after `ms` that is `min` minutes past 00:00 UTC. */
const nextUtc = (ms: number, min = 0) => {
  const at = Math.floor(ms / DAY) * DAY + min * 60_000
  return at >= ms ? at : at + DAY
}

function rig(policy: Policy = BANDED, settings: Partial<KeeperSettings> = {}) {
  const chain = fakeChain({
    quotes: [
      quote({ address: ETH, startTick: tickAt(2000), revision: 3n }),
      quote({ address: USDC, decimals: 6, startTick: tickAt(1, 6), revision: 1n }),
      quote({ address: BALLAST, startTick: tickAt(1e-5), revision: 5n }),
    ],
  })
  const clock = { now: T0 }
  const alerts: string[] = []
  const state = { ethUsd: 2000, usd: { [USDC]: 1, [BALLAST]: 1e-5 } as Record<string, number> }
  const discover = async (): Promise<QuoteList> => {
    const row = (address: Address, symbol: string): IndexedQuote => ({
      address,
      symbol,
      registered: true,
      ethPerUnitWei: ethPer(state.usd[address]!, state.ethUsd),
    })
    return { ok: true, quotes: [row(USDC, 'USDC'), row(BALLAST, 'BALLAST')], lagS: 3 }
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
      overrides: { [USDC]: { fixedUsd: 1 } },
      policy,
      dryRun: false,
      minBalanceWei: 10n ** 15n,
      alertCooldownMs: 6 * 3600_000,
      intervalMs: 300_000,
      ...settings,
    },
  })
  return { chain, clock, alerts, state, keeper, at: (ms: number) => void (clock.now = ms) }
}

/** Past the start's min gap: the run owed at start goes through (nothing is off centre), and the day is done. */
async function started(r: ReturnType<typeof rig>) {
  r.at(T0 + GAP)
  const first = await r.keeper.cycle()
  assert.equal(first.daily, true)
  assert.equal(r.chain.sentBatches.length, 0)
}

test('defaults: a daily run at 00:00 UTC, a 50% band between runs, re-centre to the nearest tick', () => {
  assert.equal(DEFAULT_POLICY.dailyAtUtcMin, 0)
  assert.equal(DEFAULT_POLICY.deviationBps, 5_000)
  assert.equal(DEFAULT_POLICY.recenterBps, 0)
  assert.equal(loadConfig({ KEEPER_DAILY_AT_UTC: '13:30' }).policy.dailyAtUtcMin, 810)
  assert.equal(loadConfig({ KEEPER_DAILY_AT_UTC: '7:05' }).policy.dailyAtUtcMin, 425)
  assert.equal(loadConfig({ KEEPER_DAILY_AT_UTC: 'OFF' }).policy.dailyAtUtcMin, null)
  assert.equal(loadConfig({ KEEPER_DAILY_AT_UTC: '' }).policy.dailyAtUtcMin, 0)
  for (const bad of ['24:00', '12:60', '1230', 'noon', '-1:00'])
    assert.throws(() => loadConfig({ KEEPER_DAILY_AT_UTC: bad }), /HH:MM/, bad)
  assert.throws(() => loadConfig({ KEEPER_RECENTER_BPS: '5001' }), /at most KEEPER_DEVIATION_BPS/)
  assert.equal(loadConfig({ KEEPER_DEVIATION_BPS: '300', KEEPER_RECENTER_BPS: '300' }).policy.recenterBps, 300)
})

test('between runs a move inside the band waits; the daily run re-centres every off-centre quote in ONE batch', async () => {
  const r = rig()
  await started(r)
  r.state.ethUsd = 2100 // +5%
  r.state.usd[BALLAST] = 1.03e-5 // +3% in dollars, a tick or more off centre
  for (let t = T0 + GAP + 300_000; t < nextUtc(T0); t += 3 * 3600_000) {
    r.at(t)
    const rep = await r.keeper.cycle()
    assert.ok(!rep.daily)
    assert.ok(rep.decisions.every((d) => d.decision.kind === 'hold'))
  }
  assert.equal(r.chain.sentBatches.length, 0)

  r.at(nextUtc(T0) + 60_000)
  const run = await r.keeper.cycle()
  assert.equal(run.daily, true)
  assert.deepEqual(r.chain.sentBatches, [
    [
      { quote: ETH, tick: tickAt(2100), expectedRevision: 3n },
      { quote: BALLAST, tick: tickAt(1.03e-5), expectedRevision: 5n },
    ],
  ])
  // the stablecoin sits on its nearest tick: never written
  const usdc = run.decisions.find((d) => d.address === USDC)!
  assert.equal(usdc.decision.kind === 'hold' && usdc.decision.reason, 'same_tick')

  // once a day: the rest of the day holds again
  r.at(nextUtc(T0) + 3600_000)
  const after = await r.keeper.cycle()
  assert.ok(!after.daily)
  assert.equal(r.chain.sentBatches.length, 1)
  assert.deepEqual(r.alerts, [])
})

test('the daily run follows KEEPER_DAILY_AT_UTC, and nothing at all runs daily when it is off', async () => {
  const at = { ...BANDED, dailyAtUtcMin: 13 * 60 }
  const r = rig(at)
  await started(r)
  r.state.ethUsd = 2100
  r.at(nextUtc(T0, 13 * 60) - 60_000) // 12:59
  assert.ok(!(await r.keeper.cycle()).daily)
  r.at(nextUtc(T0, 13 * 60))
  assert.equal((await r.keeper.cycle()).daily, true)
  assert.equal(r.chain.sentBatches.length, 1)
  r.at(nextUtc(T0) + 60_000) // midnight is not this schedule
  assert.ok(!(await r.keeper.cycle()).daily)
  // a run time the keeper slept through is made up at the next cycle
  r.state.ethUsd = 2000
  r.at(nextUtc(T0, 13 * 60) + DAY + 5 * 3600_000)
  assert.equal((await r.keeper.cycle()).daily, true)
  assert.equal(r.chain.sentBatches.length, 2)

  const off = rig({ ...BANDED, dailyAtUtcMin: null })
  off.at(T0 + GAP)
  off.state.ethUsd = 2100
  for (let d = 0; d < 3; d++) {
    off.at(nextUtc(off.clock.now + 1) + 60_000)
    assert.ok(!(await off.keeper.cycle()).daily)
  }
  assert.equal(off.chain.sentBatches.length, 0, 'inside the 10% band, without a daily run, nothing is written')
})

test('a move past the band is written at once, and off-centre quotes ride along in the same transaction', async () => {
  const r = rig()
  await started(r)
  r.state.ethUsd = 2240 // +12%, past the 10% band
  r.state.usd[BALLAST] = 1.03e-5 // in band, off centre
  r.at(T0 + GAP + 300_000)
  const rep = await r.keeper.cycle()
  assert.ok(!rep.daily)
  assert.deepEqual(r.chain.sentBatches, [
    [
      { quote: ETH, tick: tickAt(2240), expectedRevision: 3n },
      { quote: BALLAST, tick: tickAt(1.03e-5), expectedRevision: 5n },
    ],
  ])
  const byQuote = new Map(rep.decisions.map((d) => [d.address, d]))
  assert.equal(byQuote.get(ETH)!.recentered, undefined)
  assert.equal(byQuote.get(BALLAST)!.recentered, true)
  assert.equal(byQuote.get(BALLAST)!.decision.kind, 'update')
  assert.equal(byQuote.get(USDC)!.decision.kind, 'hold')
})

test('ride-along quotes never go out alone: if the quote past its band drops out, nothing is sent', async () => {
  const r = rig()
  await started(r)
  r.chain.simulateError = (us) => (us.some((u) => u.quote === ETH) ? revert('StaleQuoteRevision', ETH) : undefined)
  r.state.ethUsd = 2240
  r.state.usd[BALLAST] = 1.03e-5
  r.at(T0 + GAP + 300_000)
  const rep = await r.keeper.cycle()
  assert.deepEqual(r.chain.simulated.map((b) => b.map((u) => u.quote)), [[ETH, BALLAST], [BALLAST]])
  assert.equal(r.chain.sentBatches.length, 0)
  assert.deepEqual(rep.updates, [])
})

test('ride-along off (re-centre band = trigger band): only the quote past its band is written', async () => {
  const r = rig({ ...BANDED, recenterBps: BANDED.deviationBps })
  await started(r)
  r.state.ethUsd = 2240
  r.state.usd[BALLAST] = 1.03e-5
  r.at(T0 + GAP + 300_000)
  await r.keeper.cycle()
  assert.deepEqual(r.chain.sentBatches.map((b) => b.map((u) => u.quote)), [[ETH]])
})

test('the run owed at start waits out the min gap, and a failed transaction keeps it pending', async () => {
  const r = rig()
  r.state.ethUsd = 2100 // off centre from the start
  const first = await r.keeper.cycle()
  assert.equal(first.daily, true)
  const eth = first.decisions.find((d) => d.address === ETH)!
  assert.equal(eth.decision.kind === 'refuse' && eth.decision.reason, 'min_gap')
  assert.equal(r.chain.sentBatches.length, 0)

  // the gap passed, but the fee is above the cap: still pending
  r.at(T0 + GAP)
  const send = r.chain.send
  r.chain.send = async () => {
    throw new FeeTooHigh('maxFeePerGas above the cap')
  }
  assert.equal((await r.keeper.cycle()).daily, true)
  assert.equal(r.chain.sentBatches.length, 0)

  r.chain.send = send
  r.at(T0 + GAP + 300_000)
  assert.equal((await r.keeper.cycle()).daily, true)
  assert.deepEqual(r.chain.sentBatches.map((b) => b.map((u) => u.quote)), [[ETH]])
  // done for the day
  r.at(T0 + GAP + 600_000)
  assert.ok(!(await r.keeper.cycle()).daily)
})

test('dry run: the daily run simulates its batch and counts as done', async () => {
  const r = rig(DEFAULT_POLICY, { dryRun: true })
  await started(r)
  r.state.ethUsd = 2100
  r.at(nextUtc(T0) + 60_000)
  const run = await r.keeper.cycle()
  assert.equal(run.daily, true)
  assert.deepEqual(run.updates.map((u) => u.quote), [ETH])
  assert.equal(r.chain.sentBatches.length, 0)
  r.at(nextUtc(T0) + 3600_000)
  assert.ok(!(await r.keeper.cycle()).daily)
})
