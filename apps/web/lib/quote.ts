'use client'

import { formatUnits, zeroAddress, type Address } from 'viem'
import type { QuoteRow } from './api'
import { DEPLOYMENT } from './config'
import { useEthUsd, useQuoteRows } from './hooks'

/** The asset a token is priced in (its pool's other currency), with what the UI needs to show amounts and USD. */
export interface QuoteInfo {
  address: Address
  symbol: string
  decimals: number
  /** USD per whole unit; 0 when unknown (an asset with no price source yet). */
  usd: number
  isEth: boolean
  /** Registered for new launches, with its opening tick (token0 frame). */
  registered: boolean
  startTickToken0Frame: number
  /** How the indexer prices it (`/quotes` → priceKind), when served. */
  priceKind?: string
}

const isWeth = (a: string) => DEPLOYMENT.weth !== zeroAddress && a.toLowerCase() === DEPLOYMENT.weth.toLowerCase()

function info(r: Pick<QuoteRow, 'id' | 'symbol' | 'decimals'> & Partial<QuoteRow>, ethUsd: number): QuoteInfo {
  const isEth = r.id === zeroAddress
  const perUnit = r.ethPerUnitWei && r.ethPerUnitWei !== '0' ? Number(r.ethPerUnitWei) / 1e18 : 0
  return {
    address: r.id,
    symbol: isEth ? 'ETH' : r.symbol,
    decimals: r.decimals,
    // a dollar stablecoin is $1 by definition, the same rule the indexer prices it by
    usd: isEth || isWeth(r.id) ? ethUsd : r.priceKind === 'usd' ? 1 : perUnit * ethUsd,
    priceKind: r.priceKind,
    isEth,
    registered: r.registered ?? false,
    startTickToken0Frame: r.startTickToken0Frame ?? 0,
  }
}

/** Quote assets the factory knows (from the indexer), ETH first; `registered` are the ones new launches may use. */
export function useQuotes() {
  const ethUsd = useEthUsd()
  const q = useQuoteRows()
  const list = (q.data ?? []).map((r) => info(r, ethUsd)).sort((a, b) => Number(b.isEth) - Number(a.isEth))
  return { list, registered: list.filter((x) => x.registered), isLoading: q.isLoading, isError: q.isError }
}

/** The quote asset of one token, from its indexed row (symbol, decimals) or ETH by default. */
export function useQuoteOf(address: Address | undefined, symbol?: string, decimals?: number): QuoteInfo {
  const ethUsd = useEthUsd()
  const quotes = useQuoteRows()
  const a = address ?? zeroAddress
  const row = quotes.data?.find((r) => r.id.toLowerCase() === a.toLowerCase())
  return info(row ?? { id: a, symbol: symbol ?? (a === zeroAddress ? 'ETH' : '…'), decimals: decimals ?? 18 }, ethUsd)
}

/** `amount` (base units) as a readable number, e.g. 1,234.5678. */
export function fmtAmount(amount: bigint, decimals: number, digits = 4): string {
  const v = Number(formatUnits(amount, decimals))
  if (v === 0) return '0'
  if (Math.abs(v) < 10 ** -digits) return `<${10 ** -digits}`
  if (Math.abs(v) >= 1e6) return v.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 2 })
  return v.toLocaleString('en-US', { maximumFractionDigits: digits })
}

export const fmtQ = (amount: bigint, q: Pick<QuoteInfo, 'decimals' | 'symbol'>, digits = 4) => `${fmtAmount(amount, q.decimals, digits)} ${q.symbol}`

/** USD value of `amount` of `q`, or 0 when its price is unknown. */
export const quoteUsd = (amount: bigint, q: Pick<QuoteInfo, 'decimals' | 'usd'>) => (q.usd ? Number(formatUnits(amount, q.decimals)) * q.usd : 0)

/** Price of one whole token (priceWei is quote base units per 1e18 token units) in whole quote units. */
export const priceInQuote = (priceWei: bigint | string, q: Pick<QuoteInfo, 'decimals'>) => Number(priceWei) / 10 ** q.decimals
