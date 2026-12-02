// ETH/USD from two independent sources: Chainlink's ETH/USD aggregator on Base mainnet (through the first of
// PRICE_RPC_URLS that answers with a fresh, positive round) and Coinbase's public spot price. The keeper only acts on
// the mean when both are present and agree within 2%; anything else is a skipped cycle, never a guess.
import { aggregatorAbi, ETH_USD_PRICE_FEED } from '@rdctd/sdk'
import { createPublicClient, http } from 'viem'
import { base } from 'viem/chains'
import { errText, hostOf } from './log.ts'

/** A Chainlink round older than this is refused (the feed's heartbeat on Base is 20 min). */
export const MAX_ROUND_AGE_S = 2 * 3600
/** The two sources must agree within this (relative to their mean). */
export const MAX_DISAGREEMENT_BPS = 200
/** The ETH/USD aggregator answers with 8 decimals (fixed for this feed; saves a call per cycle). */
const FEED_DECIMALS = 8
export const SPOT_URL = 'https://api.coinbase.com/v2/prices/ETH-USD/spot'

export interface Round {
  answer: bigint
  updatedAt: bigint
}

/** One way to read the aggregator (one per price RPC); `host` is for logs. */
export interface ChainlinkReader {
  host: string
  latest(): Promise<Round>
}

export interface PriceDeps {
  chainlink: ChainlinkReader[]
  /** Second source; resolves to its USD price or throws. */
  spot(): Promise<number>
  nowS(): number
}

export type PriceFailure =
  'chainlink_unavailable' | 'chainlink_stale' | 'chainlink_nonpositive' | 'spot_unavailable' | 'disagree'

export type PriceResult =
  | { ok: true; ethUsd: number; chainlink: number; spot: number; rpcHost: string; roundAgeS: number }
  | { ok: false; reason: PriceFailure; detail: string }

export function chainlinkReader(rpcUrl: string, feed: `0x${string}` = ETH_USD_PRICE_FEED): ChainlinkReader {
  const client = createPublicClient({
    chain: base,
    transport: http(rpcUrl, { timeout: 10_000, retryCount: 1 }),
  })
  return {
    host: hostOf(rpcUrl),
    async latest() {
      const [, answer, , updatedAt] = await client.readContract({
        address: feed,
        abi: aggregatorAbi,
        functionName: 'latestRoundData',
      })
      return { answer, updatedAt }
    },
  }
}

/** Coinbase spot: `{"data":{"amount":"1685.39","base":"ETH","currency":"USD"}}`. Anything else is an error. */
export function coinbaseSpot(fetchImpl: typeof fetch = fetch, url = SPOT_URL): () => Promise<number> {
  return async () => {
    const res = await fetchImpl(url, {
      signal: AbortSignal.timeout(10_000),
      headers: { accept: 'application/json' },
    })
    if (!res.ok) throw new Error(`spot HTTP ${res.status}`)
    const body = (await res.json()) as { data?: { amount?: unknown; base?: unknown; currency?: unknown } }
    const d = body?.data
    if (!d || d.base !== 'ETH' || d.currency !== 'USD' || typeof d.amount !== 'string')
      throw new Error('spot: malformed answer')
    const v = Number(d.amount)
    if (!Number.isFinite(v) || v <= 0) throw new Error(`spot: bad amount ${d.amount}`)
    return v
  }
}

export async function readEthUsd(deps: PriceDeps): Promise<PriceResult> {
  // Chainlink: the first RPC with a usable round wins; a lagging or failing RPC falls through to the next
  let failure: { reason: PriceFailure; detail: string } = {
    reason: 'chainlink_unavailable',
    detail: 'no price RPC configured',
  }
  let chainlink: { usd: number; host: string; ageS: number } | undefined
  const nowS = deps.nowS()
  for (const r of deps.chainlink) {
    let round: Round
    try {
      round = await r.latest()
    } catch (e) {
      failure = { reason: 'chainlink_unavailable', detail: `${r.host}: ${errText(e)}` }
      continue
    }
    if (round.answer <= 0n) {
      failure = { reason: 'chainlink_nonpositive', detail: `${r.host}: answer ${round.answer}` }
      continue
    }
    const ageS = nowS - Number(round.updatedAt)
    // a round from the future is as untrustworthy as an old one (allow a little clock skew)
    if (ageS > MAX_ROUND_AGE_S || ageS < -300) {
      failure = { reason: 'chainlink_stale', detail: `${r.host}: round is ${ageS}s old` }
      continue
    }
    chainlink = { usd: Number(round.answer) / 10 ** FEED_DECIMALS, host: r.host, ageS }
    break
  }
  if (!chainlink) return { ok: false, ...failure }

  let spot: number
  try {
    spot = await deps.spot()
    if (!Number.isFinite(spot) || spot <= 0) throw new Error(`bad value ${spot}`)
  } catch (e) {
    return { ok: false, reason: 'spot_unavailable', detail: errText(e) }
  }

  const mean = (chainlink.usd + spot) / 2
  const diffBps = (Math.abs(chainlink.usd - spot) / mean) * 10_000
  if (diffBps > MAX_DISAGREEMENT_BPS)
    return {
      ok: false,
      reason: 'disagree',
      detail: `chainlink ${chainlink.usd} vs spot ${spot} (${Math.round(diffBps)} bps)`,
    }
  return {
    ok: true,
    ethUsd: mean,
    chainlink: chainlink.usd,
    spot,
    rpcHost: chainlink.host,
    roundAgeS: chainlink.ageS,
  }
}
