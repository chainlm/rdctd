// Pure TypeScript twin of contracts/src/launchpad/FeeMath.sol and the hook's rate/split logic. Integer math is
// bigint with the same floor/ceil rounding as OpenZeppelin `Math.mulDiv`, so results match the contracts exactly.
// Errors throw `FeeMathError` named after the Solidity custom error.
import { MAX_TOTAL_FEE_RATE, PERCENTAGE_SCALE, RATE_SCALE, BPS, LAUNCH_SUPPLY } from './constants.ts'
import type { TaxConfiguration, TaxPolicy, ProtocolFeeConfiguration, FeeSlotInput } from './types.ts'

export class FeeMathError extends Error {
  readonly error: string
  constructor(error: string) {
    super(error)
    this.error = error
    this.name = 'FeeMathError'
  }
}
const fail = (error: string): never => {
  throw new FeeMathError(error)
}

/** `FeeMath.Rates`: each rate is a fraction of RATE_SCALE (1e24 = 100% of the trade amount). */
export interface Rates {
  quoteRate: bigint
  burnRate: bigint
  protocolRate: bigint
  creatorRate: bigint
  dividendRate: bigint
  integratorRate: bigint
  surchargeRate: bigint
}

const big = (v: number | bigint) => BigInt(v)
const min = (a: bigint, b: bigint) => (a < b ? a : b)
const max = (a: bigint, b: bigint) => (a > b ? a : b)
export const mulDiv = (a: bigint, b: bigint, d: bigint) => (a * b) / d
export const mulDivUp = (a: bigint, b: bigint, d: bigint) => {
  const p = a * b
  return p === 0n ? 0n : (p - 1n) / d + 1n
}

function validateProtocol(p: ProtocolFeeConfiguration) {
  if (
    big(p.protocolTaxShare) > PERCENTAGE_SCALE ||
    big(p.minimumProtocolFeeRate) > big(p.maximumProtocolFeeRate) ||
    big(p.maximumProtocolFeeRate) > MAX_TOTAL_FEE_RATE
  )
    fail('InvalidProtocolFeeConfiguration')
}

function validateSideBounds(minimum: bigint, maximum: bigint, protocolMinimum: bigint) {
  if (
    minimum > maximum ||
    maximum > MAX_TOTAL_FEE_RATE ||
    (minimum !== 0n && minimum < protocolMinimum) ||
    (maximum !== 0n && maximum < protocolMinimum)
  )
    fail('InvalidTaxBounds')
}

/** `FeeMath.validatePolicy`. */
export function validatePolicy(policy: TaxPolicy, supply: bigint = LAUNCH_SUPPLY): void {
  validateProtocol(policy.protocolFeeConfiguration)
  const minimum = big(policy.protocolFeeConfiguration.minimumProtocolFeeRate)
  const b = policy.taxFeeBounds
  validateSideBounds(big(b.minimumBuyTaxRate), big(b.maximumBuyTaxRate), minimum)
  validateSideBounds(big(b.minimumSellTaxRate), big(b.maximumSellTaxRate), minimum)
  const anti = policy.antiSnipeConfiguration
  const start = big(anti.startTotalFeeRate)
  if (
    start > MAX_TOTAL_FEE_RATE ||
    (anti.windowSeconds !== 0 && (start < big(b.maximumBuyTaxRate) || start < big(b.maximumSellTaxRate)))
  )
    fail('InvalidFeeSchedule')
  if (policy.minimumDividendHoldingRequirement > supply) fail('InvalidMinimumDividendHoldingRequirement')
}

/** `FeeMath.protocolRateNumerator`: the protocol cut of a side's tax, clamped to [min, max] of trade volume.
 *  Denominator is PERCENTAGE_SCALE². */
export function protocolRateNumerator(totalTaxRate: number | bigint, protocol: ProtocolFeeConfiguration): bigint {
  validateProtocol(protocol)
  const total = big(totalTaxRate)
  if (total > MAX_TOTAL_FEE_RATE) fail('InvalidTaxConfiguration')
  if (total === 0n) return 0n
  if (total < big(protocol.minimumProtocolFeeRate)) fail('InvalidTaxConfiguration')
  return min(
    max(total * big(protocol.protocolTaxShare), big(protocol.minimumProtocolFeeRate) * PERCENTAGE_SCALE),
    big(protocol.maximumProtocolFeeRate) * PERCENTAGE_SCALE,
  )
}

/** `FeeMath.validateTax`; returns whether the launch gets a dividend tracker. */
export function validateTax(tax: TaxConfiguration, policy: TaxPolicy, supply: bigint = LAUNCH_SUPPLY): boolean {
  validatePolicy(policy, supply)
  const b = policy.taxFeeBounds
  if (
    tax.buyTaxRate < b.minimumBuyTaxRate ||
    tax.buyTaxRate > b.maximumBuyTaxRate ||
    tax.sellTaxRate < b.minimumSellTaxRate ||
    tax.sellTaxRate > b.maximumSellTaxRate
  )
    fail('InvalidTaxConfiguration')
  const p = policy.protocolFeeConfiguration
  const buyRemainder = big(tax.buyTaxRate) * PERCENTAGE_SCALE - protocolRateNumerator(tax.buyTaxRate, p)
  const sellRemainder = big(tax.sellTaxRate) * PERCENTAGE_SCALE - protocolRateNumerator(tax.sellTaxRate, p)
  const shares =
    big(tax.creatorAllocationShare) +
    big(tax.burnAllocationShare) +
    big(tax.dividendAllocationShare) +
    big(tax.integratorAllocationShare)
  if (buyRemainder === 0n && sellRemainder === 0n) {
    if (shares !== 0n || tax.minimumDividendHolding !== 0n) fail('InvalidTaxConfiguration')
    return false
  }
  if (shares !== PERCENTAGE_SCALE) fail('InvalidTaxConfiguration')
  const dividendsEnabled = tax.dividendAllocationShare !== 0
  if (dividendsEnabled) {
    if (tax.minimumDividendHolding < policy.minimumDividendHoldingRequirement || tax.minimumDividendHolding > supply)
      fail('InvalidMinimumDividendHoldingRequirement')
  } else if (tax.minimumDividendHolding !== 0n) {
    fail('InvalidTaxConfiguration')
  }
  return dividendsEnabled
}

/** `FeeMath.rates`: a side's tax (plus surcharge) as 1e24-scaled rates. */
export function feeRates(
  totalTaxRate: number | bigint,
  protocol: ProtocolFeeConfiguration,
  tax: TaxConfiguration,
  surchargeRate: bigint = 0n,
): Rates {
  const total = big(totalTaxRate)
  if (total > MAX_TOTAL_FEE_RATE || surchargeRate > MAX_TOTAL_FEE_RATE - total) fail('InvalidFeeSchedule')
  const protocolNumerator = protocolRateNumerator(total, protocol)
  const remainder = total * PERCENTAGE_SCALE - protocolNumerator
  const r: Rates = {
    protocolRate: protocolNumerator * PERCENTAGE_SCALE,
    creatorRate: remainder * big(tax.creatorAllocationShare),
    burnRate: remainder * big(tax.burnAllocationShare),
    dividendRate: remainder * big(tax.dividendAllocationShare),
    integratorRate: remainder * big(tax.integratorAllocationShare),
    surchargeRate: surchargeRate * PERCENTAGE_SCALE * PERCENTAGE_SCALE,
    quoteRate: 0n,
  }
  r.quoteRate = r.protocolRate + r.creatorRate + r.dividendRate + r.integratorRate + r.surchargeRate
  if (r.quoteRate + r.burnRate !== (total + surchargeRate) * PERCENTAGE_SCALE * PERCENTAGE_SCALE)
    fail('InvalidTaxConfiguration')
  return r
}

/** `FeeMath.surcharge`: anti-snipe extra (PERCENTAGE_SCALE units) on top of the side tax, decaying linearly from
 *  `startTotalFeeRate` at launch to zero after the window. */
export function antiSnipeSurcharge(
  normalFeeRate: number | bigint,
  openingTotalRate: number | bigint,
  launchTime: bigint,
  duration: number | bigint,
  timestamp: bigint,
  enabled: boolean,
): bigint {
  const normal = big(normalFeeRate)
  const opening = big(openingTotalRate)
  const window = big(duration)
  if (normal > MAX_TOTAL_FEE_RATE || opening > MAX_TOTAL_FEE_RATE) fail('InvalidFeeSchedule')
  if (!enabled || window === 0n) return 0n
  if (normal > opening) fail('InvalidFeeSchedule')
  if (timestamp <= launchTime) return opening - normal
  const elapsed = timestamp - launchTime
  if (elapsed >= window) return 0n
  return mulDiv(opening - normal, window - elapsed, window)
}

/** Anti-snipe state of a live pool, as the hook stores it (`poolConfig`). */
export interface AntiSnipeState {
  enabled: boolean
  /** Pool creation timestamp (seconds). */
  launchTime: bigint
  /** Current (or simulated) block timestamp. */
  now: bigint
  /** The creator's launch buy is exempt from the surcharge. */
  exempt?: boolean
}

/** `LaunchHook._rates`: the rates a buy or sell pays right now, including any anti-snipe surcharge. */
export function sideRates(tax: TaxConfiguration, policy: TaxPolicy, isBuy: boolean, antiSnipe?: AntiSnipeState): Rates {
  const sideTax = isBuy ? tax.buyTaxRate : tax.sellTaxRate
  const anti = policy.antiSnipeConfiguration
  const extra = antiSnipe
    ? antiSnipeSurcharge(
        sideTax,
        anti.startTotalFeeRate,
        antiSnipe.launchTime,
        anti.windowSeconds,
        antiSnipe.now,
        antiSnipe.enabled && !antiSnipe.exempt,
      )
    : 0n
  return feeRates(sideTax, policy.protocolFeeConfiguration, tax, extra)
}

/** `LaunchHook._isSurchargeWindowActive`: exact-output swaps revert while this is true. */
export function exactOutputRestricted(tax: TaxConfiguration, policy: TaxPolicy, isBuy: boolean, s: AntiSnipeState): boolean {
  const anti = policy.antiSnipeConfiguration
  if (!s.enabled || anti.windowSeconds === 0) return false
  if (anti.startTotalFeeRate === (isBuy ? tax.buyTaxRate : tax.sellTaxRate)) return false
  if (s.now <= s.launchTime) return true
  return s.now - s.launchTime < BigInt(anti.windowSeconds)
}

function validateRates(first: bigint, second: bigint) {
  const maximum = MAX_TOTAL_FEE_RATE * PERCENTAGE_SCALE * PERCENTAGE_SCALE
  if (first > maximum || second > maximum - first) fail('InvalidFeeSchedule')
}

/** `FeeMath.specifiedFee`: fee on the leg the swapper fixed. Exact input is gross; exact output is net, grossed up
 *  with one combined denominator (rounded up). */
export function specifiedFee(amount: bigint, specifiedRate: bigint, otherRate: bigint, exactOutput: boolean): bigint {
  validateRates(specifiedRate, otherRate)
  if (!exactOutput) return mulDiv(amount, specifiedRate, RATE_SCALE)
  return mulDivUp(amount, specifiedRate, RATE_SCALE - specifiedRate - otherRate)
}

/** `FeeMath.unspecifiedFee`: fee on the other leg, from what the pool moved on it. */
export function unspecifiedFee(poolAmount: bigint, specifiedRate: bigint, unspecifiedRate: bigint, exactOutput: boolean): bigint {
  validateRates(specifiedRate, unspecifiedRate)
  if (exactOutput) return mulDivUp(poolAmount, unspecifiedRate, RATE_SCALE - unspecifiedRate)
  return mulDiv(poolAmount, unspecifiedRate, RATE_SCALE - specifiedRate)
}

export interface QuoteFeeSplit {
  protocol: bigint
  surcharge: bigint
  creator: bigint
  dividend: bigint
  integrator: bigint
}

/** `FeeMath.splitQuoteFee`: how a quote-currency fee is credited (the last non-zero bucket absorbs rounding). */
export function splitQuoteFee(amount: bigint, rate: Rates): QuoteFeeSplit {
  const out: QuoteFeeSplit = { protocol: 0n, surcharge: 0n, creator: 0n, dividend: 0n, integrator: 0n }
  if (amount === 0n) return out
  if (rate.quoteRate === 0n) fail('InvalidFeeSchedule')
  out.protocol = mulDiv(amount, rate.protocolRate, rate.quoteRate)
  out.surcharge = mulDiv(amount, rate.surchargeRate, rate.quoteRate)
  const remaining = amount - out.protocol - out.surcharge
  const allocationRate = rate.creatorRate + rate.dividendRate + rate.integratorRate
  if (allocationRate === 0n) {
    if (rate.protocolRate !== 0n) out.protocol += remaining
    else out.surcharge += remaining
  } else if (rate.dividendRate !== 0n) {
    out.creator = mulDiv(remaining, rate.creatorRate, allocationRate)
    out.integrator = mulDiv(remaining, rate.integratorRate, allocationRate)
    out.dividend = remaining - out.creator - out.integrator
  } else if (rate.creatorRate !== 0n) {
    out.integrator = mulDiv(remaining, rate.integratorRate, allocationRate)
    out.creator = remaining - out.integrator
  } else {
    out.integrator = remaining
  }
  return out
}

/** `LaunchHook._creditCreatorTax`: the creator amount per fee slot by `weightBps`; the last slot takes the
 *  remainder. With no slots given, the hook's default is one 100% creator slot. */
export function splitCreatorFee(amount: bigint, slots: readonly Pick<FeeSlotInput, 'relativeWeightBps'>[]): bigint[] {
  if (slots.length === 0) return [amount]
  let credited = 0n
  return slots.map((slot, i) => {
    const share = i + 1 === slots.length ? amount - credited : (amount * BigInt(slot.relativeWeightBps)) / BPS
    credited += share
    return share
  })
}

/** Fees of one swap, as the hook takes them. */
export interface SwapFeePreview {
  /** Buy = quote in, token out. Exact-in buys and exact-out sells fix the quote leg. */
  quoteIsSpecified: boolean
  /** Fee on the specified leg (taken in beforeSwap). */
  specifiedFee: bigint
  /** Fee on the unspecified leg (taken in afterSwap); undefined until `poolUnspecified` is known. */
  unspecifiedFee?: bigint
  /** The two fees by currency: quote fee (split by `splitQuoteFee`) and burn fee (launched token, to the sink). */
  quoteFee?: bigint
  burnFee?: bigint
}

/**
 * Fees of a swap of `amount` on the specified leg. `poolUnspecified` is what the pool itself moves on the other leg
 * (from a v4 quote of the swap after the specified fee); pass it to also get the unspecified fee.
 * Exact input: the user pays `amount` and the pool swaps `amount - specifiedFee`; the user receives
 * `poolUnspecified - unspecifiedFee`. Exact output: the user receives `amount`, the pool outputs
 * `amount + specifiedFee`, and the user pays `poolUnspecified + unspecifiedFee`.
 */
export function previewSwapFee(args: {
  rates: Rates
  isBuy: boolean
  exactOutput: boolean
  amount: bigint
  poolUnspecified?: bigint
}): SwapFeePreview {
  const { rates, isBuy, exactOutput, amount, poolUnspecified } = args
  const quoteIsSpecified = isBuy !== exactOutput
  const [specifiedRate, otherRate] = quoteIsSpecified ? [rates.quoteRate, rates.burnRate] : [rates.burnRate, rates.quoteRate]
  const spec = specifiedFee(amount, specifiedRate, otherRate, exactOutput)
  const out: SwapFeePreview = { quoteIsSpecified, specifiedFee: spec }
  if (poolUnspecified !== undefined) {
    const unspec = unspecifiedFee(poolUnspecified, specifiedRate, otherRate, exactOutput)
    out.unspecifiedFee = unspec
    out.quoteFee = quoteIsSpecified ? spec : unspec
    out.burnFee = quoteIsSpecified ? unspec : spec
  }
  return out
}

/** One side of a tax preview: the hook rates plus the same figures as plain percentages of trade volume. */
export interface SideTaxPreview {
  rates: Rates
  /** Percent of trade volume (e.g. 0.5 = 0.5%). */
  percent: { total: number; protocol: number; creator: number; burn: number; dividend: number; integrator: number; surcharge: number }
}

export interface TaxPreview {
  dividendsEnabled: boolean
  minimumDividendHoldingRequirement: bigint
  buy: SideTaxPreview
  sell: SideTaxPreview
}

const toPercent = (rate: bigint) => Number((rate * 1_000_000n) / RATE_SCALE) / 10_000

function side(rates: Rates): SideTaxPreview {
  return {
    rates,
    percent: {
      total: toPercent(rates.quoteRate + rates.burnRate),
      protocol: toPercent(rates.protocolRate),
      creator: toPercent(rates.creatorRate),
      burn: toPercent(rates.burnRate),
      dividend: toPercent(rates.dividendRate),
      integrator: toPercent(rates.integratorRate),
      surcharge: toPercent(rates.surchargeRate),
    },
  }
}

/**
 * Twin of `factory.previewTaxConfiguration` (validates the configuration against the policy and returns buy/sell
 * rates). With `antiSnipe` it returns the rates a live pool charges at `antiSnipe.now`, surcharge included.
 */
export function previewTax(
  config: TaxConfiguration,
  policy: TaxPolicy,
  opts: { supply?: bigint; antiSnipe?: AntiSnipeState } = {},
): TaxPreview {
  const dividendsEnabled = validateTax(config, policy, opts.supply ?? LAUNCH_SUPPLY)
  return {
    dividendsEnabled,
    minimumDividendHoldingRequirement: policy.minimumDividendHoldingRequirement,
    buy: side(sideRates(config, policy, true, opts.antiSnipe)),
    sell: side(sideRates(config, policy, false, opts.antiSnipe)),
  }
}
