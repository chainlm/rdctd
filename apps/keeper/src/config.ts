// Environment -> typed config. The key is read here and never logged: `describeConfig` prints only whether it is
// set, and every URL as its host.
import { ETH_USD_PRICE_RPC, resolveLaunchpadNetwork, type ResolvedLaunchpadNetwork } from '@rdctd/sdk'
import { hostOf } from './log.ts'

export const DEFAULT_RPC_URL = 'https://sepolia.base.org'
/** Two public Base mainnet RPCs for the Chainlink read (the feed is on Base mainnet, also when the keeper runs on the
 *  testnet); the second is only used when the first fails. */
export const DEFAULT_PRICE_RPC_URLS = [ETH_USD_PRICE_RPC, 'https://base-rpc.publicnode.com']

/** A quote named in KEEPER_QUOTES / KEEPER_SKIP_QUOTES: ETH, the deployment's WETH, or an address (lowercase). */
export type QuoteSelector = 'ETH' | 'WETH' | `0x${string}`

/** Per-quote settings (KEEPER_QUOTE_OVERRIDES), on top of the global policy. */
export interface QuoteOverride {
  /** This quote's own target opening market cap. */
  targetMcapUsd?: number
  /** This quote's own largest move per write, in tick spacings (a volatile quote may need more room). */
  maxStepSpacings?: number
  /** A constant USD price (1 for a dollar stablecoin): no indexer price needed. */
  fixedUsd?: number
}

/** The decision thresholds (src/decide.ts). */
export interface Policy {
  targetMcapUsd: number
  /** Between daily runs: hold while the opening market cap is within this many bps of the target. A wide safety
   *  band; the daily run does the regular re-centring. */
  deviationBps: number
  /** The re-centre band: at the daily run, and for the quotes that ride along with any other write, a quote further
   *  than this from the target goes to its nearest tick. 0: every quote whose nearest tick differs. Equal to
   *  `deviationBps`: no ride-along. */
  recenterBps: number
  /** Minutes after 00:00 UTC of the daily re-centre (one transaction for every quote off its nearest tick); null: no
   *  daily run, only the `deviationBps` band. */
  dailyAtUtcMin: number | null
  /** Refuse a move of more than this many tick spacings in one write. */
  maxStepSpacings: number
  /** Seconds between two writes for the same quote (and after a start, before the first). */
  minGapS: number
  /** Writes per quote in a rolling 24 h. */
  maxUpdatesPerDay: number
  /** ETH/USD outside this band is not trusted: refuse. */
  ethUsdMin: number
  ethUsdMax: number
  /** A quote's USD price that moved more than this many bps since the previous cycle is refused once: a real move
   *  is confirmed by the next cycle, a glitch is not. */
  maxPriceJumpBps: number
  /** An indexer further behind the chain than this (seconds) does not price anything. */
  maxIndexerLagS: number
}

export interface Config {
  /** Unset: the keeper stays up but idle (no reads, no key), no transaction is ever sent. */
  privateKey?: `0x${string}`
  rpcUrl: string
  network: ResolvedLaunchpadNetwork
  /** 'all': every registered quote (ETH, WETH and what the indexer lists); otherwise only these. */
  quotes: 'all' | QuoteSelector[]
  /** Never priced, whatever the list says. */
  skipQuotes: QuoteSelector[]
  /** Keyed by lowercase address (ETH is 0x0). */
  overrides: Record<string, QuoteOverride>
  /** The indexer API (`/quotes`, `/lag`). Unset: only ETH and WETH, the quotes ETH/USD prices by itself. */
  indexerUrl?: string
  intervalS: number
  policy: Policy
  /** Cap on maxFeePerGas, in wei. */
  maxFeeWei: bigint
  priceRpcUrls: string[]
  dryRun: boolean
  alertWebhookUrl?: string
  /** Below this balance the keeper alerts (rate-limited); it keeps working. */
  minBalanceWei: bigint
  /** One alert per kind per this many seconds. */
  alertCooldownS: number
  /** The internal /health port (bound to 127.0.0.1 unless HEALTH_HOST says otherwise). */
  port: number
  healthHost: string
}

type Env = Record<string, string | undefined>

const num = (env: Env, key: string, fallback: number, min = 0): number => {
  const v = env[key]?.trim()
  if (v === undefined || v === '') return fallback
  const n = Number(v)
  if (!Number.isFinite(n) || n < min) throw new Error(`${key} must be a number >= ${min}`)
  return n
}

const int = (env: Env, key: string, fallback: number, min = 0): number => {
  const n = num(env, key, fallback, min)
  if (!Number.isSafeInteger(n)) throw new Error(`${key} must be an integer`)
  return n
}

/** Anything but an explicit 0/false/no/off is "on": a typo keeps the keeper in dry run. */
const dryRunFlag = (v: string | undefined): boolean => {
  const s = v?.trim().toLowerCase()
  return !(s === '0' || s === 'false' || s === 'no' || s === 'off')
}

const isUrl = (u: string) => /^https?:\/\/\S+$/.test(u)
const ADDRESS = /^0x[0-9a-fA-F]{40}$/

/** A comma list of ETH / WETH / addresses; `all` (or the fallback when unset) as is. */
function parseSelectors(env: Env, key: string, fallback: 'all' | ''): 'all' | QuoteSelector[] {
  const raw = env[key]?.trim() || fallback
  if (raw.toLowerCase() === 'all') return 'all'
  const out = new Set<QuoteSelector>()
  for (const part of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
    const up = part.toUpperCase()
    if (up === 'ETH' || up === 'WETH') out.add(up)
    else if (ADDRESS.test(part)) out.add(part.toLowerCase() as QuoteSelector)
    else throw new Error(`${key}: ${part} is not ETH, WETH or an address`)
  }
  return [...out]
}

/** KEEPER_QUOTE_OVERRIDES: `{ "<address>": { "targetMcapUsd"?, "maxStepSpacings"?, "fixedUsd"? } }`, strictly. */
function parseOverrides(raw: string | undefined): Record<string, QuoteOverride> {
  const text = raw?.trim()
  if (!text) return {}
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error('KEEPER_QUOTE_OVERRIDES must be JSON')
  }
  if (!json || typeof json !== 'object' || Array.isArray(json))
    throw new Error('KEEPER_QUOTE_OVERRIDES must be an object keyed by quote address')
  const out: Record<string, QuoteOverride> = {}
  for (const [k, v] of Object.entries(json)) {
    const at = `KEEPER_QUOTE_OVERRIDES ${k}`
    if (!ADDRESS.test(k)) throw new Error(`${at}: the key must be an address (ETH is 0x0000…0000)`)
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${at}: must be an object`)
    const o: QuoteOverride = {}
    for (const [f, x] of Object.entries(v)) {
      const n = typeof x === 'number' && Number.isFinite(x) ? x : Number.NaN
      if (f === 'targetMcapUsd' || f === 'fixedUsd') {
        if (!(n > 0)) throw new Error(`${at}.${f} must be a positive number`)
        o[f] = n
      } else if (f === 'maxStepSpacings') {
        if (!Number.isSafeInteger(n) || n < 1) throw new Error(`${at}.${f} must be an integer >= 1`)
        o[f] = n
      } else throw new Error(`${at}: unknown field ${f} (targetMcapUsd, maxStepSpacings, fixedUsd)`)
    }
    const key = k.toLowerCase()
    if (key in out) throw new Error(`${at}: listed twice`)
    out[key] = o
  }
  return out
}

/** KEEPER_DAILY_AT_UTC: `HH:MM` (UTC) -> minutes after midnight; `off` -> null. Unset: 00:00. */
function parseDailyAt(raw: string | undefined): number | null {
  const v = raw?.trim().toLowerCase()
  if (!v) return 0
  if (v === 'off') return null
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(v)
  if (!m) throw new Error('KEEPER_DAILY_AT_UTC must be HH:MM (UTC) or off')
  return Number(m[1]) * 60 + Number(m[2])
}

export function loadConfig(env: Env = process.env): Config {
  const key = env.KEEPER_PRIVATE_KEY?.trim() || undefined
  if (key && !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error('KEEPER_PRIVATE_KEY must be a 32-byte hex key')
  const rpcUrl = env.RPC_URL?.trim() || DEFAULT_RPC_URL
  const network = resolveLaunchpadNetwork({
    network: env.LAUNCHPAD_NETWORK,
    rpcUrl,
  })

  const quotes = parseSelectors(env, 'KEEPER_QUOTES', 'all')
  const skipQuotes = parseSelectors(env, 'KEEPER_SKIP_QUOTES', '')
  const overrides = parseOverrides(env.KEEPER_QUOTE_OVERRIDES)
  const indexerUrl = env.INDEXER_URL?.trim().replace(/\/+$/, '') || undefined
  if (indexerUrl && !isUrl(indexerUrl)) throw new Error('INDEXER_URL must be an http(s) URL')

  const policy: Policy = {
    targetMcapUsd: num(env, 'KEEPER_TARGET_MCAP_USD', 5000, 1),
    // 5000 = the widest band: in practice the daily run is the only write, as the reference schedule does (owner, 2026-11-29)
    deviationBps: int(env, 'KEEPER_DEVIATION_BPS', 5_000),
    recenterBps: int(env, 'KEEPER_RECENTER_BPS', 0),
    dailyAtUtcMin: parseDailyAt(env.KEEPER_DAILY_AT_UTC),
    maxStepSpacings: int(env, 'KEEPER_MAX_STEP_SPACINGS', 10, 1),
    minGapS: int(env, 'KEEPER_MIN_GAP_S', 600),
    maxUpdatesPerDay: int(env, 'KEEPER_MAX_UPDATES_PER_DAY', 24, 1),
    ethUsdMin: num(env, 'KEEPER_ETH_USD_MIN', 500, 1),
    ethUsdMax: num(env, 'KEEPER_ETH_USD_MAX', 20_000, 1),
    maxPriceJumpBps: int(env, 'KEEPER_MAX_PRICE_JUMP_BPS', 2_000, 100),
    maxIndexerLagS: int(env, 'KEEPER_MAX_INDEXER_LAG_S', 900, 30),
  }
  // A write lands on the nearest tick, within half a spacing (±1.01% at 200) of the target. A band narrower than
  // ~1.5% leaves no hysteresis: small moves around a tick boundary would trigger a write every min gap.
  if (policy.deviationBps < 150 || policy.deviationBps > 5_000)
    throw new Error('KEEPER_DEVIATION_BPS must be within 150..5000')
  if (policy.recenterBps > policy.deviationBps)
    throw new Error('KEEPER_RECENTER_BPS must be at most KEEPER_DEVIATION_BPS')
  if (policy.ethUsdMin >= policy.ethUsdMax)
    throw new Error('KEEPER_ETH_USD_MIN must be below KEEPER_ETH_USD_MAX')

  const priceRpcUrls = (env.PRICE_RPC_URLS?.trim() || DEFAULT_PRICE_RPC_URLS.join(','))
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (priceRpcUrls.length < 2) throw new Error('PRICE_RPC_URLS needs at least two RPC URLs (comma-separated)')
  if (!priceRpcUrls.every(isUrl)) throw new Error('PRICE_RPC_URLS must be http(s) URLs')

  const alertWebhookUrl = env.ALERT_WEBHOOK_URL?.trim() || undefined
  if (alertWebhookUrl && !/^https:\/\/\S+$/.test(alertWebhookUrl))
    throw new Error('ALERT_WEBHOOK_URL must be an https URL')

  const maxFeeGwei = num(env, 'KEEPER_MAX_FEE_GWEI', 1)
  if (!(maxFeeGwei > 0)) throw new Error('KEEPER_MAX_FEE_GWEI must be positive')
  const minBalance = env.KEEPER_MIN_BALANCE_WEI?.trim()
  if (minBalance && !/^\d+$/.test(minBalance))
    throw new Error('KEEPER_MIN_BALANCE_WEI must be an integer (wei)')

  return {
    privateKey: key as `0x${string}` | undefined,
    rpcUrl,
    network,
    quotes: quotes === 'all' ? 'all' : quotes,
    skipQuotes: skipQuotes === 'all' ? [] : skipQuotes,
    overrides,
    indexerUrl,
    intervalS: int(env, 'KEEPER_INTERVAL_S', 300, 10),
    policy,
    // gwei can be fractional (L2 fees are far below 1 gwei): go through micro-gwei to stay in integers
    maxFeeWei: BigInt(Math.round(maxFeeGwei * 1e6)) * 1000n,
    priceRpcUrls,
    dryRun: dryRunFlag(env.KEEPER_DRY_RUN),
    alertWebhookUrl,
    minBalanceWei: minBalance ? BigInt(minBalance) : 10n ** 15n,
    alertCooldownS: int(env, 'KEEPER_ALERT_COOLDOWN_S', 21_600),
    port: int(env, 'PORT', 8080),
    healthHost: env.HEALTH_HOST?.trim() || '127.0.0.1',
  }
}

/** Safe to log: no key, no full URLs. */
export function describeConfig(c: Config): Record<string, unknown> {
  return {
    network: c.network.network,
    chainId: c.network.chain.id,
    rpcHost: hostOf(c.rpcUrl),
    priceRpcHosts: c.priceRpcUrls.map(hostOf),
    quotes: c.quotes,
    skipQuotes: c.skipQuotes,
    overrides: c.overrides,
    indexerHost: c.indexerUrl ? hostOf(c.indexerUrl) : undefined,
    intervalS: c.intervalS,
    policy: c.policy,
    maxFeeWei: c.maxFeeWei,
    dryRun: c.dryRun,
    minBalanceWei: c.minBalanceWei,
    alertCooldownS: c.alertCooldownS,
    alertHost: c.alertWebhookUrl ? hostOf(c.alertWebhookUrl) : undefined,
    // plain names: the logger masks values under key-like names, even booleans
    signerConfigured: !!c.privateKey,
    alertsConfigured: !!c.alertWebhookUrl,
  }
}
