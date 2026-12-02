import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  LAUNCH_SUPPLY,
  MAX_TICK,
  MIN_TICK,
  openingMarketCap,
  startTickForMarketCap,
  TICK_SPACING,
} from '@ballast/sdk'
import { decide, type DecideInput } from '../src/decide.ts'
import { DEFAULT_POLICY, deployOpeningTick, POLICY } from './helpers.ts'

const NOW = 1_800_000_000
const TARGET = POLICY.targetMcapUsd
/** A tick that opens at the target at ETH = $2,000. */
const T = startTickForMarketCap({ marketCapUsd: TARGET, quoteUsd: 2000 })
/** Market cap in ETH at T: the USD cap is this times ETH/USD. */
const CAP_ETH = openingMarketCap({ startTickToken0Frame: T }).marketCapInQuote

function input(over: Partial<DecideInput> = {}): DecideInput {
  return {
    nowS: NOW,
    ethUsd: 2000,
    quote: { registered: true, decimals: 18, startTick: T, revision: 7n },
    supply: LAUNCH_SUPPLY,
    tickSpacing: TICK_SPACING,
    writesS: [],
    lastWriteS: NOW - 3600,
    policy: POLICY,
    ...over,
  }
}

const show = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? `${x}n` : x))

/** The ETH/USD at which tick T opens at TARGET * (1 + bps / 10_000). */
const ethForDeviation = (bps: number) => (TARGET * (1 + bps / 10_000)) / CAP_ETH

test('defaults are the spec values', () => {
  assert.deepEqual(DEFAULT_POLICY, {
    targetMcapUsd: 5000,
    deviationBps: 5_000,
    recenterBps: 0,
    dailyAtUtcMin: 0,
    maxStepSpacings: 10,
    minGapS: 600,
    maxUpdatesPerDay: 24,
    ethUsdMin: 500,
    ethUsdMax: 20_000,
    maxPriceJumpBps: 2_000,
    maxIndexerLagS: 900,
  })
})

test('deviation threshold, both sides, above and below the target', () => {
  for (const sign of [1, -1]) {
    const inside = decide(input({ ethUsd: ethForDeviation(sign * 299) }))
    assert.equal(inside.kind, 'hold', `${sign * 299} bps`)
    assert.equal(inside.kind === 'hold' && inside.reason, 'in_band')
    const exact = decide(input({ ethUsd: ethForDeviation(sign * 300) }))
    assert.equal(exact.kind, 'hold', 'exactly at the threshold holds')
    const outside = decide(input({ ethUsd: ethForDeviation(sign * 301) }))
    assert.equal(outside.kind, 'update', `${sign * 301} bps`)
  }
})

test('an update lands on the tick QuotesCard computes, with the read revision', () => {
  for (const eth of [1234.56, 1685.39, 2100, 2999.99, 4321, 9876.5]) {
    const policy = { ...POLICY, maxStepSpacings: 1_000_000 }
    const quote = { registered: true, decimals: 18, startTick: T, revision: 42n }
    const d = decide(input({ ethUsd: eth, policy, quote }))
    const expected = startTickForMarketCap({
      marketCapUsd: TARGET,
      quoteUsd: eth,
      supply: LAUNCH_SUPPLY,
      quoteDecimals: 18,
      tickSpacing: TICK_SPACING,
    })
    if (d.kind === 'hold') {
      assert.equal(expected === T || d.reason === 'in_band', true)
      continue
    }
    assert.equal(d.kind, 'update', `${eth}: ${show(d)}`)
    if (d.kind !== 'update') continue
    assert.equal(d.tick, expected, `${eth}`)
    assert.equal(d.expectedRevision, 42n)
    assert.equal(d.fromTick, T)
    assert.ok(d.tick % TICK_SPACING === 0)
    // the new tick is within half a spacing (±1.01%) of the target
    assert.ok(Math.abs(d.newMcapUsd / TARGET - 1) < 0.0102, `${eth}: ${d.newMcapUsd}`)
  }
})

test('first cycle after a deploy: the floored deploy tick is in band at the deploy price', () => {
  for (const eth of [800, 1500, 1685, 1720, 2000, 2468, 3333, 4000, 7777, 12_000, 19_999]) {
    const tick = deployOpeningTick(TARGET, eth)
    // the script floors, the SDK rounds to nearest: they differ by at most one spacing, never by more
    const nearest = startTickForMarketCap({ marketCapUsd: TARGET, quoteUsd: eth })
    assert.ok(nearest - tick === 0 || nearest - tick === TICK_SPACING, `${eth}: ${tick} vs ${nearest}`)
    const d = decide(
      input({ ethUsd: eth, quote: { registered: true, decimals: 18, startTick: tick, revision: 1n } }),
    )
    assert.equal(d.kind, 'hold', `${eth}: ${show(d)}`)
    assert.ok(d.kind === 'hold' && d.deviationBps < 203, `${eth}: one floored spacing is at most 2.02%`)
  }
})

test('the live GIWA Sepolia deploy tick (-196600) is consistent with a ~$1,720 deploy price', () => {
  assert.equal(deployOpeningTick(5000, 1720), -196_600)
  assert.equal(
    decide(
      input({ ethUsd: 1720, quote: { registered: true, decimals: 18, startTick: -196_600, revision: 1n } }),
    ).kind,
    'hold',
  )
})

test('never returns a no-op as an update', () => {
  // with a zero band, a price that still rounds to the current tick must hold, not write the same tick
  const zero = { ...POLICY, deviationBps: 0 }
  const d = decide(input({ ethUsd: ethForDeviation(40), policy: zero }))
  assert.equal(d.kind, 'hold')
  assert.equal(d.kind === 'hold' && d.reason, 'same_tick')
  // sweep: whatever the price and the band, an update always changes the tick
  for (let i = 0; i < 400; i++) {
    const eth = 600 + i * 47.3
    const startTick = T + (((i * 7) % 21) - 10) * TICK_SPACING
    for (const policy of [POLICY, zero]) {
      const r = decide(
        input({ ethUsd: eth, policy, quote: { registered: true, decimals: 18, startTick, revision: 1n } }),
      )
      if (r.kind === 'update') assert.notEqual(r.tick, startTick)
    }
  }
})

test('absolute ETH/USD band, both sides', () => {
  const at = (eth: number) =>
    decide(
      input({ ethUsd: eth, quote: { registered: true, decimals: 18, startTick: T + 2000, revision: 1n } }),
    )
  assert.equal(at(POLICY.ethUsdMin - 0.01).kind, 'refuse')
  assert.equal((at(POLICY.ethUsdMin - 0.01) as { reason: string }).reason, 'price_out_of_band')
  assert.notEqual((at(POLICY.ethUsdMin) as { reason?: string }).reason, 'price_out_of_band')
  assert.notEqual((at(POLICY.ethUsdMax) as { reason?: string }).reason, 'price_out_of_band')
  assert.equal((at(POLICY.ethUsdMax + 0.01) as { reason: string }).reason, 'price_out_of_band')
})

test('bad inputs are refused', () => {
  for (const eth of [0, -1, Number.NaN, Number.POSITIVE_INFINITY])
    assert.equal((decide(input({ ethUsd: eth })) as { reason: string }).reason, 'bad_price')
  assert.equal((decide(input({ tickSpacing: 0 })) as { reason: string }).reason, 'bad_state')
  assert.equal((decide(input({ supply: 0n })) as { reason: string }).reason, 'bad_state')
  const unregistered = decide(
    input({ quote: { registered: false, decimals: 0, startTick: 0, revision: 2n } }),
  )
  assert.equal((unregistered as { reason: string }).reason, 'not_registered')
})

test('step limit: exactly max spacings passes, one more is refused', () => {
  const target = startTickForMarketCap({ marketCapUsd: TARGET, quoteUsd: 2000 })
  const at = (spacings: number) =>
    decide(
      input({
        quote: { registered: true, decimals: 18, startTick: target + spacings * TICK_SPACING, revision: 1n },
      }),
    )
  const ok = at(POLICY.maxStepSpacings)
  assert.equal(ok.kind, 'update')
  assert.equal(ok.kind === 'update' && ok.steps, POLICY.maxStepSpacings)
  const down = at(-POLICY.maxStepSpacings)
  assert.equal(down.kind, 'update')
  const tooFar = at(POLICY.maxStepSpacings + 1)
  assert.equal(tooFar.kind, 'refuse')
  assert.equal((tooFar as { reason: string }).reason, 'step_too_large')
  assert.equal((at(-POLICY.maxStepSpacings - 1) as { reason: string }).reason, 'step_too_large')
})

test('min gap: one second short is refused, exactly the gap passes', () => {
  const moved = { ethUsd: ethForDeviation(800) }
  const short = decide(input({ ...moved, lastWriteS: NOW - POLICY.minGapS + 1 }))
  assert.equal((short as { reason: string }).reason, 'min_gap')
  assert.equal(decide(input({ ...moved, lastWriteS: NOW - POLICY.minGapS })).kind, 'update')
})

test('daily cap: counts only the last 24 h', () => {
  const moved = { ethUsd: ethForDeviation(800) }
  const recent = (n: number) => Array.from({ length: n }, (_, i) => NOW - 3600 - i * 60)
  assert.equal(decide(input({ ...moved, writesS: recent(POLICY.maxUpdatesPerDay - 1) })).kind, 'update')
  const capped = decide(input({ ...moved, writesS: recent(POLICY.maxUpdatesPerDay) }))
  assert.equal((capped as { reason: string }).reason, 'daily_cap')
  const old = Array.from({ length: 50 }, (_, i) => NOW - 86_400 - i)
  assert.equal(decide(input({ ...moved, writesS: old })).kind, 'update')
})

test('clamps: a tick outside the factory range is refused, not clamped', () => {
  const policy = { ...POLICY, targetMcapUsd: 1e-30 }
  const d = decide(input({ policy }))
  assert.equal(d.kind, 'refuse')
  assert.equal((d as { reason: string }).reason, 'tick_out_of_range')
  const high = decide(input({ policy: { ...POLICY, targetMcapUsd: 1e60 } }))
  assert.equal((high as { reason: string }).reason, 'tick_out_of_range')
  assert.ok(MIN_TICK < T && T < MAX_TICK)
})

test('alignment follows the live tick spacing', () => {
  for (const spacing of [1, 10, 60, 200, 1000]) {
    const startTick = Math.round(T / spacing) * spacing
    const policy = { ...POLICY, maxStepSpacings: 1_000_000 }
    const d = decide(
      input({
        ethUsd: 2400,
        tickSpacing: spacing,
        policy,
        quote: { registered: true, decimals: 18, startTick, revision: 1n },
      }),
    )
    assert.equal(d.kind, 'update', `spacing ${spacing}`)
    assert.ok(d.kind === 'update' && d.tick % spacing === 0)
    assert.equal(
      d.kind === 'update' && d.tick,
      startTickForMarketCap({ marketCapUsd: TARGET, quoteUsd: 2400, tickSpacing: spacing }),
    )
  }
})

// ---- quotes priced by something other than ETH/USD (src/quotes.ts) ----

const usdc = (startTick: number, revision = 4n) => ({ registered: true, decimals: 6, startTick, revision })
/** The USDC tick that opens at the target at $1. */
const U = startTickForMarketCap({ marketCapUsd: TARGET, quoteUsd: 1, quoteDecimals: 6 })

test('a 6-decimal quote at its own USD price: the same tick QuotesCard computes', () => {
  for (const usd of [0.97, 1, 1.03, 1.5]) {
    const d = decide(
      input({
        price: { ok: true, usd, source: 'indexer' },
        quote: usdc(U + 8 * TICK_SPACING),
        policy: { ...POLICY, maxStepSpacings: 100 },
      }),
    )
    assert.equal(d.kind, 'update', `${usd}: ${show(d)}`)
    assert.equal(
      d.kind === 'update' && d.tick,
      startTickForMarketCap({ marketCapUsd: TARGET, quoteUsd: usd, quoteDecimals: 6, tickSpacing: TICK_SPACING }),
    )
    assert.equal(d.kind === 'update' && d.expectedRevision, 4n)
  }
  // ETH/USD does not move a dollar quote: at $1 its target tick holds whatever ETH does
  for (const eth of [900, 2000, 15_000])
    assert.equal(decide(input({ ethUsd: eth, price: { ok: true, usd: 1, source: 'usd_peg' }, quote: usdc(U) })).kind, 'hold')
})

test('a missing, stale or nonsensical quote price is refused, never written', () => {
  const at = (price: Parameters<typeof decide>[0]['price']) => decide(input({ price, quote: usdc(U + 2000) }))
  assert.equal((at({ ok: false, reason: 'no_price_source', detail: 'x' }) as { reason: string }).reason, 'no_price_source')
  assert.equal((at({ ok: false, reason: 'stale_price', detail: 'x' }) as { reason: string }).reason, 'stale_price')
  for (const usd of [0, -1, Number.NaN, Number.POSITIVE_INFINITY])
    assert.equal((at({ ok: true, usd, source: 'indexer' }) as { reason: string }).reason, 'bad_price', String(usd))
  // and the ETH/USD sanity band still guards every quote: all prices but fixed ones derive from it
  const d = decide(input({ ethUsd: 100, price: { ok: true, usd: 1, source: 'indexer' }, quote: usdc(U + 2000) }))
  assert.equal((d as { reason: string }).reason, 'price_out_of_band')
})

test('price jump: beyond the limit since the previous cycle is refused once, within it passes', () => {
  const quote = usdc(U + 6 * TICK_SPACING)
  const price = { ok: true, usd: 1, source: 'indexer' } as const
  const jumped = decide(input({ price, prevUsd: 1 / 1.21, quote }))
  assert.equal(jumped.kind, 'refuse')
  assert.equal((jumped as { reason: string }).reason, 'price_jump')
  assert.equal(decide(input({ price, prevUsd: 1 / 1.19, quote })).kind, 'update')
  assert.equal(decide(input({ price, prevUsd: 1.3, quote })).kind, 'refuse', 'down as well as up')
  // no previous price (first cycle): nothing to compare
  assert.equal(decide(input({ price, quote })).kind, 'update')
  // in band: a jump alone is no reason to alert
  assert.equal(decide(input({ price, prevUsd: 2, quote: usdc(U) })).kind, 'hold')
})

test('per-quote overrides arrive as the policy: own target, own step limit', () => {
  const quote = usdc(U + 15 * TICK_SPACING)
  const price = { ok: true, usd: 1, source: 'indexer' } as const
  assert.equal((decide(input({ price, quote })) as { reason: string }).reason, 'step_too_large')
  const wide = decide(input({ price, quote, policy: { ...POLICY, maxStepSpacings: 20 } }))
  assert.equal(wide.kind === 'update' && wide.tick, U)
  const own = decide(input({ price, quote: usdc(U), policy: { ...POLICY, targetMcapUsd: 4500 } }))
  assert.equal(own.kind === 'update' && own.tick, startTickForMarketCap({ marketCapUsd: 4500, quoteUsd: 1, quoteDecimals: 6 }))
})
