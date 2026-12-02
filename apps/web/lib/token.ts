import {
  antiSnipeSurcharge,
  exactOutputRestricted,
  RATE_SCALE,
  REFERENCE_TAX_POLICY,
  sideRates,
  type Rates,
  type TaxConfiguration,
  type TaxPolicy,
} from '@rdctd/sdk'
import { zeroAddress } from 'viem'
import type { PolicyRow, TaxPolicyJson, TokenBase, TokenMetaRow } from './api'

/** The metadata keys the launch form writes (and every page reads back). */
export const META_KEYS = ['image', 'description', 'website', 'x', 'telegram'] as const
export type TokenMeta = Partial<Record<(typeof META_KEYS)[number], string>> & Record<string, string | undefined>

/** A token's onchain key/value metadata, whether the indexer sent it as a JSON string (lists) or an object. */
export function tokenMeta(t: Pick<TokenMetaRow, 'metadata'> | null | undefined): TokenMeta {
  const m = t?.metadata
  if (!m) return {}
  if (typeof m === 'object') return m as TokenMeta
  try {
    const parsed = JSON.parse(m) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as TokenMeta) : {}
  } catch {
    return {}
  }
}

/** A social handle or URL as a link (handles get the site's base). */
export function socialHref(v: string, base: string): string {
  return /^https?:\/\//.test(v) ? v : `${base}${v.replace(/^@/, '')}`
}

const X_HOSTS = ['x.com', 'www.x.com', 'mobile.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com']

/** The token's X link: an https URL on x.com or twitter.com, or a bare handle (`name`, `@name`) on x.com; null for
 *  anything else, which is then not shown. */
export function xHref(v: string | undefined): string | null {
  const s = v?.trim() ?? ''
  if (/^@?[A-Za-z0-9_]{1,15}$/.test(s)) return `https://x.com/${s.replace(/^@/, '')}`
  try {
    const u = new URL(s)
    return u.protocol === 'https:' && !u.username && !u.password && !u.port && X_HOSTS.includes(u.hostname) ? u.href : null
  } catch {
    return null
  }
}

/**
 * The X post a token was launched from. Launches made from X keep the post's URL in the `x` metadata key
 * (`https://x.com/<username>/status/<id>`); a plain handle or profile link is the project's own X account instead.
 */
export function xLaunchPost(v: string | undefined): { handle: string; url: string } | null {
  const m = v?.trim().match(/^https:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status\/(\d{1,25})(?:[/?#].*)?$/)
  return m ? { handle: m[1]!, url: `https://x.com/${m[1]}/status/${m[2]}` } : null
}

/** 24 h change in percent from basis points. */
export const changePct = (bps: number | undefined) => (bps ?? 0) / 100

/** Rates of the contracts are PERCENTAGE_SCALE (1e8 = 100%): as a percentage number (1e6 -> 1). */
export const ratePct = (rate: number | bigint) => Number(rate) / 1e6

/** Supply that exists now (minted minus burned), as a bigint. */
export const circulating = (t: Pick<TokenBase, 'supply' | 'burned'>) => BigInt(t.supply) - BigInt(t.burned)

/** The TaxConfiguration a launch was created with, from its indexed row. */
export function taxConfigOf(t: TokenBase): TaxConfiguration {
  return {
    buyTaxRate: t.buyTaxRate,
    sellTaxRate: t.sellTaxRate,
    creatorAllocationShare: t.creatorShare,
    burnAllocationShare: t.burnShare,
    dividendAllocationShare: t.dividendShare,
    integratorAllocationShare: t.integratorShare,
    minimumDividendHolding: BigInt(t.minimumDividendHolding),
  }
}

/** The policy frozen into a pool at launch (protocol cut and anti-snipe schedule), from its indexed row. */
export function admittedPolicyOf(t: TokenBase): TaxPolicy {
  return {
    taxFeeBounds: {
      minimumBuyTaxRate: 0,
      maximumBuyTaxRate: Math.max(t.buyTaxRate, t.sellTaxRate),
      minimumSellTaxRate: 0,
      maximumSellTaxRate: Math.max(t.buyTaxRate, t.sellTaxRate),
    },
    protocolFeeConfiguration: {
      protocolTaxShare: t.protocolTaxShare,
      minimumProtocolFeeRate: t.minimumProtocolFeeRate,
      maximumProtocolFeeRate: t.maximumProtocolFeeRate,
      protocolFeeRecipient: t.protocolFeeRecipient ?? zeroAddress,
    },
    antiSnipeConfiguration: { startTotalFeeRate: t.antiSnipeStartRate, windowSeconds: t.antiSnipeWindow },
    minimumDividendHoldingRequirement: 0n,
  }
}

/** The indexer's policy JSON as the SDK type; the reference policy until a policy is known. */
export function policyOf(p: PolicyRow | null | undefined): TaxPolicy {
  const j: TaxPolicyJson | undefined = p?.taxPolicy
  if (!j) return REFERENCE_TAX_POLICY
  return {
    taxFeeBounds: { ...j.taxFeeBounds },
    protocolFeeConfiguration: { ...j.protocolFeeConfiguration },
    antiSnipeConfiguration: { ...j.antiSnipeConfiguration },
    minimumDividendHoldingRequirement: BigInt(j.minimumDividendHoldingRequirement ?? 0),
  }
}

export function timeAgo(ts: number): string {
  const s = Math.max(0, Math.floor(Date.now() / 1000) - ts)
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  return `${Math.floor(s / 86400)}d`
}

/** Shares of trade volume one side of a launch charges, in percent (e.g. 0.5 = 0.5%). */
export interface SidePercents {
  total: number
  protocol: number
  creator: number
  burn: number
  dividend: number
  integrator: number
  surcharge: number
}

const pctOfRate = (rate: bigint) => Number((rate * 1_000_000n) / RATE_SCALE) / 10_000

function sidePercents(r: Rates): SidePercents {
  return {
    total: pctOfRate(r.quoteRate + r.burnRate),
    protocol: pctOfRate(r.protocolRate),
    creator: pctOfRate(r.creatorRate),
    burn: pctOfRate(r.burnRate),
    dividend: pctOfRate(r.dividendRate),
    integrator: pctOfRate(r.integratorRate),
    surcharge: pctOfRate(r.surchargeRate),
  }
}

/**
 * What a launch charges right now per side, with any anti-snipe surcharge (the hook's own rate math, from the SDK).
 * `exactOutputRestricted` is true while the anti-snipe window runs: the hook rejects exact-output swaps then.
 */
export function liveTax(t: TokenBase, now: number) {
  const tax = taxConfigOf(t)
  const policy = admittedPolicyOf(t)
  const anti = { enabled: t.antiSnipeEnabled, launchTime: BigInt(t.launchTime), now: BigInt(now) }
  const side = (isBuy: boolean) => {
    try {
      return sidePercents(sideRates(tax, policy, isBuy, anti))
    } catch {
      return null
    }
  }
  const surcharge = (sideTax: number) => {
    try {
      return Number(antiSnipeSurcharge(sideTax, t.antiSnipeStartRate, anti.launchTime, t.antiSnipeWindow, anti.now, t.antiSnipeEnabled)) / 1e6
    } catch {
      return 0
    }
  }
  const windowEnd = t.launchTime + t.antiSnipeWindow
  return {
    buy: side(true),
    sell: side(false),
    antiSnipeActive: t.antiSnipeEnabled && t.antiSnipeWindow > 0 && now < windowEnd,
    antiSnipeLeft: Math.max(0, windowEnd - now),
    exactOutputRestricted: {
      buy: exactOutputRestricted(tax, policy, true, anti),
      sell: exactOutputRestricted(tax, policy, false, anti),
    },
    /** Surcharge on top of the side tax right now (percent of volume). */
    surcharge: { buy: surcharge(tax.buyTaxRate), sell: surcharge(tax.sellTaxRate) },
  }
}

/** Where most of a token's tax goes, in words: the largest share names it; two large shares read as a split. */
export function taxDestination(t: Pick<TokenBase, 'dividendShare' | 'creatorShare' | 'burnShare'>): string {
  const parts = [
    { k: 'holders', v: t.dividendShare },
    { k: 'creator', v: t.creatorShare },
    { k: 'burn', v: t.burnShare },
  ].sort((a, b) => b.v - a.v)
  if (!parts[0]!.v) return 'protocol'
  return parts[1]!.v * 2 >= parts[0]!.v ? `${parts[0]!.k} + ${parts[1]!.k}` : parts[0]!.k
}
