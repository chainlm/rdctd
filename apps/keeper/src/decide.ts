// The whole price rule for one quote, as a pure function: chain state + the quote's USD price (src/quotes.ts) + ETH/USD
// + the write history in, hold / refuse / update out. No I/O, no clock: the caller passes `nowS`. The caller applies the
// quote's overrides to `policy` (its own target or step limit) before calling. The tick math is the SDK's (`openingMarketCap`,
// `startTickForMarketCap`), the same the admin panel's QuotesCard uses, so the keeper and the owner always agree on
// what a market cap means.
import { MAX_TICK, MIN_TICK, openingMarketCap, startTickForMarketCap } from '@ballast/sdk'
import type { Policy } from './config.ts'
import type { QuotePrice } from './quotes.ts'

export interface QuoteState {
  registered: boolean
  decimals: number
  /** `quoteConfig(quote).startTickToken0Frame`. */
  startTick: number
  revision: bigint
}

export interface DecideInput {
  nowS: number
  /** The checked ETH/USD of this cycle: every price but a fixed one derives from it. */
  ethUsd: number
  /** USD per whole unit of this quote; omitted for ETH/WETH (= ethUsd). */
  price?: QuotePrice
  /** This quote's USD price in the previous cycle, if it had one. */
  prevUsd?: number
  quote: QuoteState
  /** `launchSupply()` and `tickSpacing()`, read with the quote (they can change). */
  supply: bigint
  tickSpacing: number
  /** Unix seconds of this quote's writes (sent, whatever their outcome). Only the last 24 h matter. */
  writesS: readonly number[]
  /** The last write, or the process start: after a restart the keeper waits a full gap before writing. */
  lastWriteS: number
  policy: Policy
}

export type RefuseReason =
  | 'bad_price'
  | 'no_price_source'
  | 'stale_price'
  | 'price_jump'
  | 'bad_state'
  | 'price_out_of_band'
  | 'not_registered'
  | 'tick_out_of_range'
  | 'misaligned'
  | 'step_too_large'
  | 'min_gap'
  | 'daily_cap'

export type Decision =
  | { kind: 'hold'; reason: 'in_band' | 'same_tick'; mcapUsd: number; deviationBps: number }
  | { kind: 'refuse'; reason: RefuseReason; detail: string; mcapUsd?: number; deviationBps?: number }
  | {
      kind: 'update'
      tick: number
      expectedRevision: bigint
      fromTick: number
      steps: number
      mcapUsd: number
      newMcapUsd: number
      deviationBps: number
    }

const DAY_S = 86_400

export function decide(i: DecideInput): Decision {
  const p = i.policy
  const refuse = (
    reason: RefuseReason,
    detail: string,
    extra: { mcapUsd?: number; deviationBps?: number } = {},
  ) => ({ kind: 'refuse', reason, detail, ...extra }) as const

  if (!Number.isFinite(i.ethUsd) || i.ethUsd <= 0) return refuse('bad_price', `ETH/USD ${i.ethUsd}`)
  if (!Number.isSafeInteger(i.tickSpacing) || i.tickSpacing <= 0 || i.supply <= 0n)
    return refuse('bad_state', `spacing ${i.tickSpacing}, supply ${i.supply}`)
  // an implausible price is more likely a broken feed than a market: never write from it
  if (i.ethUsd < p.ethUsdMin || i.ethUsd > p.ethUsdMax)
    return refuse('price_out_of_band', `ETH/USD ${i.ethUsd} outside ${p.ethUsdMin}..${p.ethUsdMax}`)
  if (!i.quote.registered) return refuse('not_registered', 'quote is not registered on the factory')
  const price = i.price ?? ({ ok: true, usd: i.ethUsd, source: 'eth_usd' } as const)
  if (!price.ok) return refuse(price.reason, price.detail)
  const usd = price.usd
  if (!Number.isFinite(usd) || usd <= 0) return refuse('bad_price', `quote USD ${usd} (${price.source})`)

  const market = { supply: i.supply, quoteDecimals: i.quote.decimals, tickSpacing: i.tickSpacing }
  const mcapUsd = openingMarketCap({
    ...market,
    startTickToken0Frame: i.quote.startTick,
    quoteUsd: usd,
  }).marketCapUsd!
  if (!Number.isFinite(mcapUsd) || mcapUsd <= 0) return refuse('bad_state', `opening cap ${mcapUsd}`)
  const deviationBps = Math.round(Math.abs(mcapUsd / p.targetMcapUsd - 1) * 10_000 * 100) / 100
  const at = { mcapUsd, deviationBps }
  if (deviationBps <= p.deviationBps) return { kind: 'hold', reason: 'in_band', ...at }

  let tick: number
  try {
    tick = startTickForMarketCap({ ...market, marketCapUsd: p.targetMcapUsd, quoteUsd: usd })
  } catch (e) {
    return refuse('tick_out_of_range', (e as Error).message, at)
  }
  // the factory treats an equal tick as a silent no-op; never spend a transaction (and a daily slot) on one
  if (tick === i.quote.startTick) return { kind: 'hold', reason: 'same_tick', ...at }
  // the SDK already aligns and range-checks; repeated here because a revert costs gas and a backoff
  if (tick % i.tickSpacing !== 0) return refuse('misaligned', `tick ${tick} vs spacing ${i.tickSpacing}`, at)
  if (tick < MIN_TICK + i.tickSpacing || tick > MAX_TICK - i.tickSpacing)
    return refuse('tick_out_of_range', `tick ${tick}`, at)

  // a sudden move is more likely a glitch (a thin pool, a bad read) than a market: wait for the next cycle to confirm it
  if (i.prevUsd !== undefined && i.prevUsd > 0) {
    const jumpBps = Math.round(Math.abs(usd / i.prevUsd - 1) * 10_000)
    if (jumpBps > p.maxPriceJumpBps)
      return refuse('price_jump', `USD ${i.prevUsd} -> ${usd} is ${jumpBps} bps in one cycle (max ${p.maxPriceJumpBps})`, at)
  }

  const steps = Math.abs(tick - i.quote.startTick) / i.tickSpacing
  if (steps > p.maxStepSpacings)
    return refuse(
      'step_too_large',
      `${i.quote.startTick} -> ${tick} is ${steps} spacings (max ${p.maxStepSpacings})`,
      at,
    )
  const since = i.nowS - i.lastWriteS
  if (since < p.minGapS) return refuse('min_gap', `${since}s since the last write (min ${p.minGapS}s)`, at)
  const today = i.writesS.filter((t) => t > i.nowS - DAY_S).length
  if (today >= p.maxUpdatesPerDay)
    return refuse('daily_cap', `${today} writes in 24 h (max ${p.maxUpdatesPerDay})`, at)

  const newMcapUsd = openingMarketCap({
    ...market,
    startTickToken0Frame: tick,
    quoteUsd: usd,
  }).marketCapUsd!
  return {
    kind: 'update',
    tick,
    expectedRevision: i.quote.revision,
    fromTick: i.quote.startTick,
    steps,
    mcapUsd,
    newMcapUsd,
    deviationBps,
  }
}
