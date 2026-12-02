// Chainlink's ETH/USD (Ethereum mainnet) as it stood at a past moment, for quote assets pegged to the dollar
// (src/quotes.ts, kind 'usd'). GIWA has no price feed of its own.
//
// The moment of a GIWA block is the Ethereum block it builds on: the L1Block predeploy's `timestamp()` read at that
// block, so the same block always gives the same moment. The answer at that moment is found by a binary search over
// the feed's rounds (getRoundData on the current state: no archive node needed), so an index rebuilt later gives the
// same prices. Moments are rounded down to 5 minutes and cached; a live block costs one or two reads (the last rounds
// are looked at first), an old one about 20.
//
// When Ethereum cannot be reached the last answer found is used (a slightly wrong price rather than a stopped index);
// with none at all the asset reads 0 until the next lookup. Rounds older than the feed's current phase are not searched:
// such a moment gets the phase's first answer.
import { createPublicClient, http, type Address } from 'viem'
import { aggregatorAbi, ETH_USD_PRICE_FEED, ethUsdPriceRpcUrl } from '@ballast/sdk'

/** OP Stack predeploy: the Ethereum block an L2 block builds on. */
export const L1_BLOCK = '0x4200000000000000000000000000000000000015' as Address
export const l1BlockAbi = [
  { type: 'function', name: 'timestamp', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint64' }] },
] as const

const BUCKET = 300n

export interface Round {
  roundId: bigint
  answer: bigint
  updatedAt: bigint
}

/** Reads of the feed; `round` returns null for a round that does not exist. */
export interface RoundReader {
  latest(): Promise<Round>
  round(id: bigint): Promise<Round | null>
}

/** The feed's answer at unix time `ts`: the last round updated at or before it (within the current phase). */
export async function answerAt(r: RoundReader, ts: bigint): Promise<bigint> {
  const latest = await r.latest()
  if (latest.updatedAt <= ts) return latest.answer
  const base = (latest.roundId >> 64n) << 64n
  // a block being indexed live is usually only a round or two behind: look there before searching
  for (let back = 1n; back <= 3n && latest.roundId - back > base; back++) {
    const round = await r.round(latest.roundId - back)
    if (round && round.updatedAt !== 0n && round.updatedAt <= ts) return round.answer
  }
  let lo = 1n
  let hi = latest.roundId - base
  let found: bigint | null = null
  while (lo <= hi) {
    const mid = (lo + hi) / 2n
    const round = await r.round(base + mid)
    if (round && round.updatedAt !== 0n && round.updatedAt <= ts) {
      found = round.answer
      lo = mid + 1n
    } else {
      hi = mid - 1n
    }
  }
  if (found !== null) return found
  return (await r.round(base + 1n))?.answer ?? latest.answer
}

async function retry<T>(f: () => Promise<T>, tries = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await f()
    } catch (e) {
      if (i >= tries) throw e
      await new Promise((ok) => setTimeout(ok, 500 * i))
    }
  }
}

const client = createPublicClient({ transport: http(ethUsdPriceRpcUrl(process.env.L1_RPC_URL)) })

const feed: RoundReader = {
  async latest() {
    const [roundId, answer, , updatedAt] = await retry(() =>
      client.readContract({ address: ETH_USD_PRICE_FEED, abi: aggregatorAbi, functionName: 'latestRoundData' }),
    )
    return { roundId, answer, updatedAt }
  },
  async round(id) {
    try {
      const [roundId, answer, , updatedAt] = await retry(() =>
        client.readContract({ address: ETH_USD_PRICE_FEED, abi: aggregatorAbi, functionName: 'getRoundData', args: [id] }),
      )
      return { roundId, answer, updatedAt }
    } catch (e) {
      // a round that does not exist reverts; anything else (the RPC) is a real failure
      if (String((e as Error)?.message ?? e).toLowerCase().includes('revert')) return null
      throw e
    }
  },
}

const cache = new Map<bigint, Promise<bigint>>()
let lastGood = 0n

/** ETH/USD (8 decimals) at unix time `ts`, rounded down to 5 minutes; see the top of this file for failures. */
export async function ethUsdAt(ts: bigint): Promise<bigint> {
  const key = (ts / BUCKET) * BUCKET
  let p = cache.get(key)
  if (!p) {
    p = answerAt(feed, key)
    cache.set(key, p)
  }
  try {
    const v = await p
    if (v > 0n) lastGood = v
    return v
  } catch (e) {
    cache.delete(key)
    console.warn(`ETH/USD at ${key} unavailable (${(e as Error)?.message ?? e}); using the last known answer`)
    return lastGood
  }
}

/** ETH/USD (8 decimals) now; cached for a minute. */
let now: { v: bigint; at: number } | null = null
export async function ethUsdNow(): Promise<bigint> {
  if (now && Date.now() - now.at < 60_000) return now.v
  try {
    const { answer } = await feed.latest()
    now = { v: answer, at: Date.now() }
    lastGood = answer
    return answer
  } catch {
    return now?.v ?? lastGood
  }
}
