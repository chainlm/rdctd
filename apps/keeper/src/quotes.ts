// Which quotes exist and what each is worth in USD. The factory's quote registry is not enumerable, so the list comes
// from the indexer (`/quotes`, built from QuoteRegistered / QuoteUnregistered); the keeper never trusts it for state:
// every quote it might write is read again on chain (`quoteConfig`, `quoteRevision`) in the same multicall as the rest.
//
// USD per whole quote unit:
//   - ETH and the deployment's WETH: ETH/USD (Chainlink + Coinbase, src/prices.ts).
//   - KEEPER_QUOTE_OVERRIDES `fixedUsd`: that constant (a dollar stablecoin: 1).
//   - indexer `priceKind: 'usd'` (when the API serves it): 1.
//   - anything else: the indexer's `ethPerUnitWei` (its price source, apps/indexer/src/quotes.ts) × Chainlink's ETH/USD
//     (the one the indexer and the site use; already checked against Coinbase in src/prices.ts), only while
//     the indexer is fresh (`/lag` under KEEPER_MAX_INDEXER_LAG_S). No source (0) or a stale indexer: refused.
import type { Address } from 'viem'
import { errText } from './log.ts'

export interface IndexedQuote {
  address: Address
  symbol: string
  registered: boolean
  /** ETH wei per whole unit; 0n when the indexer has no price source for it. */
  ethPerUnitWei: bigint
  /** 'eth' | 'usd' | 'fixed' | 'v4pool' | 'launch' | 'none', when the API serves it. */
  priceKind?: string
}

export type QuoteList =
  | { ok: true; quotes: IndexedQuote[]; /** null when /lag did not answer */ lagS: number | null }
  | { ok: false; detail: string }

const ADDRESS = /^0x[0-9a-fA-F]{40}$/
const UINT = /^[0-9]{1,60}$/

/** One `/quotes` row, or null when it does not have the expected shape. */
export function parseQuoteRow(v: unknown): IndexedQuote | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Record<string, unknown>
  if (typeof r.id !== 'string' || !ADDRESS.test(r.id) || typeof r.registered !== 'boolean') return null
  const wei = typeof r.ethPerUnitWei === 'string' && UINT.test(r.ethPerUnitWei) ? BigInt(r.ethPerUnitWei) : 0n
  return {
    address: r.id.toLowerCase() as Address,
    symbol: typeof r.symbol === 'string' && r.symbol ? r.symbol.slice(0, 32) : `${r.id.slice(0, 8)}…`,
    registered: r.registered,
    ethPerUnitWei: wei,
    ...(typeof r.priceKind === 'string' ? { priceKind: r.priceKind } : {}),
  }
}

/** Reads `/quotes` and `/lag` of the indexer at `baseUrl`. Never throws. */
export function indexerQuotes(baseUrl: string, fetchImpl: typeof fetch = fetch): () => Promise<QuoteList> {
  const get = async (path: string) => {
    const res = await fetchImpl(`${baseUrl}${path}`, {
      signal: AbortSignal.timeout(10_000),
      headers: { accept: 'application/json' },
    })
    if (!res.ok) throw new Error(`${path} HTTP ${res.status}`)
    return res.json() as Promise<unknown>
  }
  return async () => {
    try {
      const [rows, lag] = await Promise.all([get('/quotes'), get('/lag').catch(() => null)])
      if (!Array.isArray(rows)) return { ok: false, detail: '/quotes: not a list' }
      const quotes = rows.map(parseQuoteRow).filter((q): q is IndexedQuote => q !== null)
      const l = (lag as { lagSeconds?: unknown } | null)?.lagSeconds
      return { ok: true, quotes, lagS: typeof l === 'number' && Number.isFinite(l) ? l : null }
    } catch (e) {
      return { ok: false, detail: errText(e) }
    }
  }
}

export type PriceSource = 'eth_usd' | 'fixed_usd' | 'usd_peg' | 'indexer'

export type QuotePrice =
  | { ok: true; usd: number; source: PriceSource }
  | { ok: false; reason: 'no_price_source' | 'stale_price'; detail: string }

export interface QuotePriceInput {
  ethUsd: number
  /** The ETH/USD the indexer's prices are made with (Chainlink's latest); defaults to `ethUsd`. Using the same one
   *  makes a dollar stablecoin come out at 1 and keeps the keeper on the figures the site shows. */
  ethUsdIndexer?: number
  /** ETH or the deployment's WETH. */
  ethLike: boolean
  fixedUsd?: number
  /** This quote's row from the last indexer read, if any. */
  indexed?: IndexedQuote
  /** Whether that read is from this cycle and the indexer is within the lag limit. */
  indexerFresh: boolean
  indexerDetail?: string
}

/** USD per whole unit of a quote, by the rules at the top of this file. Pure. */
export function quoteUsd(i: QuotePriceInput): QuotePrice {
  if (i.ethLike) return { ok: true, usd: i.ethUsd, source: 'eth_usd' }
  if (i.fixedUsd !== undefined) return { ok: true, usd: i.fixedUsd, source: 'fixed_usd' }
  if (i.indexed?.priceKind === 'usd') return { ok: true, usd: 1, source: 'usd_peg' }
  if (!i.indexed) return { ok: false, reason: 'no_price_source', detail: 'not listed by the indexer' }
  if (!i.indexerFresh) return { ok: false, reason: 'stale_price', detail: i.indexerDetail ?? 'indexer price is stale' }
  if (i.indexed.ethPerUnitWei === 0n || i.indexed.priceKind === 'none')
    return {
      ok: false,
      reason: 'no_price_source',
      detail: 'the indexer has no price source for it (QUOTE_PRICES)',
    }
  // a double keeps ~16 significant digits at any size: plenty for a tick (1 bp apart)
  return { ok: true, usd: (Number(i.indexed.ethPerUnitWei) / 1e18) * (i.ethUsdIndexer ?? i.ethUsd), source: 'indexer' }
}
