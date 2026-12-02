import { zeroAddress, type Address, type Hex } from 'viem'

// How a quote asset is priced in ETH. Every ETH figure the indexer keeps (volume, fees, market caps, rankings) goes
// through `ethPerUnit`, and the API serves the same number per quote so the site can show USD (ETH/USD × it).
//
// Adding a pair is configuration, not code: register the quote on the factory, then give it a price source if none of
// the automatic ones applies. Price sources come from two places, merged per address (the environment wins):
//   - the QUOTE_PRICES environment variable: JSON `{ "<address>": <source>, … }` for the chain the indexer runs on.
//     It is read at start, so changing it is a restart, not a re-index (Ponder's build id hashes source files, not
//     environment values). A malformed value or entry is logged and ignored, never a crash.
//   - the in-code defaults below (QUOTE_PRICE_DEFAULTS, per chain id). Changing this file changes the indexer's source
//     hash, so the index is rebuilt once.
// Give a pair its price source before its first launch: trades indexed before the source existed keep an ETH value of
// 0 until the next re-index (the API's live figures, `/quotes` included, follow the new source at once).
// Without any source the asset's ETH value reads 0 (its tokens still trade and show amounts in the quote itself).
//
// Automatic, with no entry:
//   - ETH (0x0) and the deployment's WETH: 1:1.
//   - A token launched on Ballast (BALLAST, or any other launch used as a quote): its own pool price, through its own
//     quote, recursively.
// By entry:
//   - { kind: 'eth' }: pegged 1:1 to ETH (another wrapped ETH).
//   - { kind: 'usd' }: pegged 1:1 to the US dollar (a USD stablecoin), at Chainlink's ETH/USD (src/ethusd.ts): as it
//     stood when the block was made while indexing, the latest in the API.
//   - { kind: 'fixed', ethPerUnitWei }: a constant, ETH wei per whole unit (testnet trials). In JSON a decimal string.
//   - { kind: 'v4pool', poolId, other, stateView? }: the spot price of a v4-style pool between this asset and `other`
//     (itself priced by these rules), read from StateView (the deployment's by default) at the block being indexed.
//   - { kind: 'none' }: environment only; switches an in-code default off (the asset reads 0).

export type QuotePriceSource =
  | { kind: 'eth' }
  | { kind: 'usd' }
  | { kind: 'fixed'; ethPerUnitWei: bigint }
  | { kind: 'v4pool'; poolId: Hex; other: Address; stateView?: Address }

export const QUOTE_PRICE_DEFAULTS: Record<number, Record<string, QuotePriceSource>> = {
  // GIWA Sepolia. BALLAST (a launch) is priced automatically.
  91342: {
    // USDC: the testnet's shared mock "USD Coin (Mock)", 6 decimals; anyone gets 10,000 from its drip(). Not Circle's.
    '0x0491d01b7baa35acfd321ba73a2d4c713fae3865': { kind: 'usd' },
  },
}

/** What a quote is priced by, for the API (`priceKind`): an entry's kind, 'launch' for a Ballast launch priced by its
 *  own pool, 'none' when nothing prices it. ETH and WETH are 'eth'. */
export type QuotePriceKind = 'eth' | 'usd' | 'fixed' | 'v4pool' | 'launch' | 'none'

/** Chainlink ETH/USD answers carry 8 decimals. */
export const ETH_USD_DECIMALS = 8

/** What the pricing needs from wherever it runs (an indexing handler or the API). */
export interface PriceReader {
  weth: Address
  stateView: Address
  /** A Ballast launch: its price (quote base units per 1e18 token units) and its quote, or null when not a launch. */
  launch(token: Address): Promise<{ priceWei: bigint; quote: Address } | null>
  decimals(asset: Address): Promise<number>
  /** sqrtPriceX96 of a v4 pool from a StateView, or 0n when it cannot be read. */
  sqrtPriceX96(stateView: Address, poolId: Hex): Promise<bigint>
  /** Chainlink's ETH/USD answer (8 decimals) for this moment, or 0n when it is unknown. */
  ethUsd(): Promise<bigint>
}

const ONE_ETH = 10n ** 18n
const Q192 = 2n ** 192n
// how many assets a price may pass through (a launch quoted in a launch quoted in … ETH)
const MAX_DEPTH = 6

const lc = (a: string) => a.toLowerCase() as Address

const ADDRESS = /^0x[0-9a-fA-F]{40}$/
const POOL_ID = /^0x[0-9a-fA-F]{64}$/
const UINT = /^[0-9]{1,60}$/

type EnvSource = QuotePriceSource | { kind: 'none' }

/** One entry of QUOTE_PRICES, checked strictly: the exact fields of its kind, nothing else. A reason when invalid. */
function parseSource(key: string, v: unknown): EnvSource | string {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'not an object'
  const o = v as Record<string, unknown>
  const only = (...fields: string[]) => {
    const extra = Object.keys(o).filter((k) => k !== 'kind' && !fields.includes(k))
    return extra.length ? `unknown field(s) ${extra.join(', ')}` : null
  }
  switch (o.kind) {
    case 'eth':
    case 'usd':
    case 'none':
      return only() ?? { kind: o.kind }
    case 'fixed': {
      const bad = only('ethPerUnitWei')
      if (bad) return bad
      const w = o.ethPerUnitWei
      if (typeof w !== 'string' || !UINT.test(w) || BigInt(w) === 0n) return 'ethPerUnitWei must be a positive integer string'
      return { kind: 'fixed', ethPerUnitWei: BigInt(w) }
    }
    case 'v4pool': {
      const bad = only('poolId', 'other', 'stateView')
      if (bad) return bad
      if (typeof o.poolId !== 'string' || !POOL_ID.test(o.poolId)) return 'poolId must be 32 bytes of hex'
      if (typeof o.other !== 'string' || !ADDRESS.test(o.other)) return 'other must be an address'
      if (o.other.toLowerCase() === key) return 'other must be a different asset'
      if (o.stateView !== undefined && (typeof o.stateView !== 'string' || !ADDRESS.test(o.stateView)))
        return 'stateView must be an address'
      return {
        kind: 'v4pool',
        poolId: o.poolId.toLowerCase() as Hex,
        other: lc(o.other),
        ...(o.stateView ? { stateView: lc(o.stateView as string) } : {}),
      }
    }
    default:
      return `unknown kind ${JSON.stringify(o.kind)} (eth, usd, fixed, v4pool, none)`
  }
}

/** QUOTE_PRICES as typed sources, keyed by lowercase address. Anything malformed is reported through `warn` and left
 *  out: bad JSON or a non-object drops the whole value, a bad entry only itself. ETH and WETH cannot be overridden. */
export function parseQuotePrices(raw: string | undefined, warn: (msg: string) => void = console.warn): Record<string, EnvSource> {
  const text = raw?.trim()
  if (!text) return {}
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch (e) {
    warn(`QUOTE_PRICES ignored: not JSON (${(e as Error).message})`)
    return {}
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    warn('QUOTE_PRICES ignored: expected an object { "<address>": { "kind": … } }')
    return {}
  }
  const out: Record<string, EnvSource> = {}
  for (const [k, v] of Object.entries(json)) {
    if (!ADDRESS.test(k)) {
      warn(`QUOTE_PRICES entry ${JSON.stringify(k)} ignored: the key must be an address`)
      continue
    }
    const key = k.toLowerCase()
    if (key === zeroAddress) {
      warn('QUOTE_PRICES entry for ETH (0x0) ignored: ETH is always 1:1')
      continue
    }
    if (key in out) {
      warn(`QUOTE_PRICES entry ${key} ignored: listed twice`)
      continue
    }
    const src = parseSource(key, v)
    if (typeof src === 'string') warn(`QUOTE_PRICES entry ${key} ignored: ${src}`)
    else out[key] = src
  }
  return out
}

/** In-code defaults for `chainId` with `env` on top (lowercase keys). A 'none' entry removes the default. */
export function mergeQuotePrices(chainId: number, env: Record<string, EnvSource>): Record<string, QuotePriceSource> {
  const out: Record<string, QuotePriceSource> = {}
  for (const [k, v] of Object.entries(QUOTE_PRICE_DEFAULTS[chainId] ?? {})) out[k.toLowerCase()] = v
  for (const [k, v] of Object.entries(env)) {
    if (v.kind === 'none') delete out[k]
    else out[k] = v
  }
  return out
}

const ENV_SOURCES = parseQuotePrices(process.env.QUOTE_PRICES)
{
  const n = Object.keys(ENV_SOURCES).length
  if (n) console.info(`QUOTE_PRICES: ${n} price source(s) from the environment: ${Object.entries(ENV_SOURCES).map(([k, v]) => `${k}=${v.kind}`).join(', ')}`)
}
const merged = new Map<number, Record<string, QuotePriceSource>>()

/** The price sources in effect on `chainId` (in-code defaults, QUOTE_PRICES on top), keyed by lowercase address. */
export function quotePriceSources(chainId: number): Record<string, QuotePriceSource> {
  let m = merged.get(chainId)
  if (!m) {
    m = mergeQuotePrices(chainId, ENV_SOURCES)
    merged.set(chainId, m)
  }
  return m
}

/** The source of an asset (lowercase address). */
function sourceOf(chainId: number, asset: string): QuotePriceSource | undefined {
  return quotePriceSources(chainId)[asset]
}

/** What prices `quote` (see QuotePriceKind). Reads the index only for an asset without an entry. */
export async function priceKindOf(chainId: number, r: PriceReader, quote: Address): Promise<QuotePriceKind> {
  const q = lc(quote)
  if (q === zeroAddress || (r.weth !== zeroAddress && q === lc(r.weth))) return 'eth'
  const src = sourceOf(chainId, q)
  if (src) return src.kind
  return (await r.launch(q)) ? 'launch' : 'none'
}

/** ETH wei per one whole unit (10^decimals base units) of `quote`; 0n when it has no price source. */
export async function ethPerUnit(chainId: number, r: PriceReader, quote: Address, depth = 0): Promise<bigint> {
  const q = lc(quote)
  if (q === zeroAddress || (r.weth !== zeroAddress && q === lc(r.weth))) return ONE_ETH
  if (depth >= MAX_DEPTH) return 0n
  const src = sourceOf(chainId, q)
  if (src?.kind === 'eth') return ONE_ETH
  if (src?.kind === 'usd') {
    const answer = await r.ethUsd()
    return answer > 0n ? (ONE_ETH * 10n ** BigInt(ETH_USD_DECIMALS)) / answer : 0n
  }
  if (src?.kind === 'fixed') return src.ethPerUnitWei
  if (src?.kind === 'v4pool') return poolPrice(chainId, r, q, src, depth)
  const launch = await r.launch(q)
  if (!launch) return 0n
  // launches have 18 decimals: priceWei is the quote's base units per whole token
  const inner = await ethPerUnit(chainId, r, launch.quote, depth + 1)
  if (!inner) return 0n
  return (launch.priceWei * inner) / 10n ** BigInt(await r.decimals(launch.quote))
}

async function poolPrice(chainId: number, r: PriceReader, q: Address, src: Extract<QuotePriceSource, { kind: 'v4pool' }>, depth: number) {
  const other = lc(src.other)
  const sqrtP = await r.sqrtPriceX96(src.stateView ?? r.stateView, src.poolId)
  if (!sqrtP) return 0n
  const otherEth = await ethPerUnit(chainId, r, other, depth + 1)
  if (!otherEth) return 0n
  const [dq, dOther] = await Promise.all([r.decimals(q), r.decimals(other)])
  const priceX192 = sqrtP * sqrtP // currency1 base units per currency0 base unit, × 2^192
  const unit = 10n ** BigInt(dq)
  const otherUnit = 10n ** BigInt(dOther)
  // currency0 is the lower address; ETH (0x0) is always currency0. One division at the end: rounding to whole base
  // units of the other asset first would throw away most of a small price against a 6-decimal asset.
  return q < other ? (priceX192 * unit * otherEth) / (Q192 * otherUnit) : (Q192 * unit * otherEth) / (priceX192 * otherUnit)
}

/** `amount` (base units of `quote`) in ETH wei. */
export async function toEthWei(chainId: number, r: PriceReader, quote: Address, amount: bigint): Promise<bigint> {
  if (!amount) return 0n
  const p = await ethPerUnit(chainId, r, quote)
  if (!p) return 0n
  return (amount * p) / 10n ** BigInt(await r.decimals(quote))
}
