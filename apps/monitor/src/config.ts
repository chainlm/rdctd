// Environment -> typed config. Secrets are read here and never logged: `describeConfig` prints only whether each
// one is set.
import { resolveLaunchpadNetwork, type ResolvedLaunchpadNetwork } from '@ballast/sdk'
import { DEFAULT_RPC_URL, parseRpcUrls } from './rpc.ts'

export { DEFAULT_RPC_URL, parseRpcUrls }

/** The cheapest current Haiku (claude-api skill, 2026-11): used only to turn a post into a launch spec. */
export const DEFAULT_MODEL = 'claude-haiku-5-5'
export const DEFAULT_SITE_URL = 'https://ballast.exchange'
/** Daily spend cap default: 100 launches that each pay today's launch fee (0.0005 ETH) and a default gas gift (0.0005
 *  ETH) = 0.1 ETH. The hourly cap alone (20 an hour) would allow 480 such launches a day. */
export const DEFAULT_DAILY_BUDGET_WEI = 10n ** 17n
/** Below this balance the bot stops launching: one launch with a gift (0.001 ETH) plus room for gas and fee pushes. */
export const DEFAULT_MIN_BALANCE_WEI = 15n * 10n ** 14n

export interface Limits {
  /** Launches per X author in a rolling 24 h window. */
  perAuthorDaily: number
  /** Launches by the whole bot in a rolling hour; beyond it posts wait (status stays pending). */
  maxPerHour: number
  minAccountAgeDays: number
  minFollowers: number
  /** The same author asking for the same symbol again within this many hours gets the existing token. */
  dedupeHours: number
  maxImageBytes: number
  /** Posts older than this when first seen are ignored (no reply): no launches hours after a pause. */
  maxPostAgeMinutes: number
  /** A post that has waited this long for the hourly cap is rejected (one reply). */
  maxQueueMinutes: number
  /** Below this parser confidence a launch request is treated as unparsable. */
  minConfidence: number
}

/** The airdrop points program (src/points/). */
export interface PointsConfig {
  /** POINTS_ENABLED (default on): the job and the API. Nothing is computed before a season has started. */
  enabled: boolean
  /** POINTS_INTERVAL_MS: time between two recomputes (default 60 s). */
  intervalMs: number
  /** POINTS_ADMIN_TOKEN: bearer token of /points/admin/* (falls back to XBOT_INTERNAL_TOKEN). */
  adminToken?: string
  /** POINTS_SEASON<id>_START / POINTS_SEASON<id>_END (ISO time or unix seconds); a row in
   *  ballast_app.points_seasons (POST /points/admin/season) wins over them. */
  seasons: Map<number, { start: number | null; end: number | null }>
  /** POINTS_EXCLUDED: comma-separated wallets that never earn (keeper, team, ...), besides the deployment's own
   *  addresses and the bot wallet. */
  excluded: string[]
  /** POINTS_VIEWS_SCHEMA: the indexer's views schema (default ballast_live). */
  viewsSchema: string
  /** L1_RPC_URL: Ethereum RPC for the Chainlink ETH/USD fallback (the SDK's public default otherwise). */
  l1RpcUrl?: string
  /** ALERT_WEBHOOK_URL: Slack/Discord webhook for the points alerts. */
  alertWebhookUrl?: string
}

export interface Config {
  enabled: boolean
  dryRun: boolean
  /** OAuth 1.0a user context of the bot account (reads mentions and posts replies); the bearer token is optional
   *  app-only auth for reads. The bot's id and handle are resolved with GET /2/users/me when not set. */
  x: {
    consumerKey: string
    consumerSecret: string
    accessToken: string
    accessTokenSecret: string
    bearerToken?: string
    botUserId?: string
    botHandle?: string
  }
  anthropicApiKey: string
  model: string
  privy: { appId: string; appSecret: string; /** PEM of the access-token key (Privy dashboard); unset = the app's JWKS. */ verificationKey?: string }
  pinataJwt: string
  privateKey: `0x${string}`
  databaseUrl: string
  /** The first of `rpcUrls` (the chain definition's RPC). */
  rpcUrl: string
  /** RPC_URL as an ordered list: the next URL is used only while the previous one fails (src/launcher.ts). */
  rpcUrls: string[]
  network: ResolvedLaunchpadNetwork
  indexerUrl?: string
  siteUrl: string
  pollMs: number
  pushIntervalMs: number
  pushMinWei: bigint
  /** Sent once from the bot to every NEW Privy wallet, so the user can claim fees without sourcing ETH (0 = off). */
  gasGiftWei: bigint
  /** Wei the bot may pay in launch fees and gas gifts in a rolling 24 h (0 = no cap). */
  dailyBudgetWei: bigint
  /** Below this wallet balance the bot stops launching until it is topped up (0 = off). */
  minBalanceWei: bigint
  /** ipfs:// image for posts without one (optional). */
  defaultImage?: string
  /** Handle lookups (POST /x/resolve) that reach X, per hour: all callers, and one caller (X-Client). */
  resolvePerHour: number
  resolvePerCallerHour: number
  /** Sign-ins (POST /x/signin) that reach Privy, per hour: all callers, and one caller (X-Client). */
  signinPerHour: number
  signinPerCallerHour: number
  /** When set, POST /x/resolve and /x/accounts require `Authorization: Bearer <token>` (the site sends it). */
  internalToken?: string
  port: number
  limits: Limits
  points: PointsConfig
  /** BUILDERS_ENABLED (default on): the builder program's API (src/builders/). Uses POINTS_VIEWS_SCHEMA and
   *  POINTS_ADMIN_TOKEN. */
  buildersEnabled: boolean
}

type Env = Record<string, string | undefined>


const num = (env: Env, key: string, fallback: number): number => {
  const v = env[key]
  if (v === undefined || v === '') return fallback
  const n = Number(v)
  if (!Number.isFinite(n) || n < 0) throw new Error(`${key} must be a non-negative number`)
  return n
}

const flag = (env: Env, key: string, fallback: boolean): boolean => {
  const v = env[key]?.trim().toLowerCase()
  if (!v) return fallback
  return v === '1' || v === 'true' || v === 'yes' || v === 'on'
}

export function loadLimits(env: Env = process.env): Limits {
  return {
    perAuthorDaily: num(env, 'XBOT_MAX_PER_AUTHOR_DAILY', 3),
    maxPerHour: num(env, 'XBOT_MAX_PER_HOUR', 20),
    minAccountAgeDays: num(env, 'XBOT_MIN_ACCOUNT_AGE_DAYS', 30),
    minFollowers: num(env, 'XBOT_MIN_FOLLOWERS', 20),
    dedupeHours: num(env, 'XBOT_DEDUPE_HOURS', 24),
    maxImageBytes: num(env, 'XBOT_MAX_IMAGE_BYTES', 4 * 1024 * 1024),
    maxPostAgeMinutes: num(env, 'XBOT_MAX_POST_AGE_MINUTES', 60),
    maxQueueMinutes: num(env, 'XBOT_MAX_QUEUE_MINUTES', 180),
    minConfidence: num(env, 'XBOT_MIN_CONFIDENCE', 0.6),
  }
}

/** A time from the environment: ISO 8601 or unix seconds; empty = not set. */
export function envTime(env: Env, key: string): number | null {
  const v = env[key]?.trim()
  if (!v) return null
  const t = /^\d+$/.test(v) ? Number(v) : Math.floor(Date.parse(v) / 1000)
  if (!Number.isSafeInteger(t) || t <= 0) throw new Error(`${key} must be an ISO time or unix seconds`)
  return t
}

export function loadPointsConfig(env: Env = process.env): PointsConfig {
  const seasons = new Map<number, { start: number | null; end: number | null }>()
  for (const key of Object.keys(env)) {
    const m = /^POINTS_SEASON(\d{1,2})_(START|END)$/.exec(key)
    if (!m) continue
    const id = Number(m[1])
    const cur = seasons.get(id) ?? { start: null, end: null }
    if (m[2] === 'START') cur.start = envTime(env, key)
    else cur.end = envTime(env, key)
    seasons.set(id, cur)
  }
  const excluded = (env.POINTS_EXCLUDED ?? '')
    .split(',')
    .map((a) => a.trim().toLowerCase())
    .filter(Boolean)
  for (const a of excluded) if (!/^0x[0-9a-f]{40}$/.test(a)) throw new Error('POINTS_EXCLUDED must be comma-separated 0x addresses')
  const views = env.POINTS_VIEWS_SCHEMA?.trim() || 'ballast_live'
  if (!/^[a-z_][a-z0-9_]*$/.test(views)) throw new Error('POINTS_VIEWS_SCHEMA must be a schema name')
  return {
    enabled: flag(env, 'POINTS_ENABLED', true),
    intervalMs: Math.max(num(env, 'POINTS_INTERVAL_MS', 60_000), 10_000),
    adminToken: env.POINTS_ADMIN_TOKEN?.trim() || undefined,
    seasons,
    excluded,
    viewsSchema: views,
    l1RpcUrl: env.L1_RPC_URL?.trim() || undefined,
    alertWebhookUrl: env.ALERT_WEBHOOK_URL?.trim() || undefined,
  }
}

/** `required` lists what the caller needs: the bot needs everything, the credential check (`pnpm auth`) only X, the
 *  local handle lookup (`pnpm resolve`) X and Privy. */
export function loadConfig(env: Env = process.env, required: 'bot' | 'auth' | 'resolve' = 'bot'): Config {
  const need = (key: string): string => {
    const v = env[key]?.trim()
    if (!v) throw new Error(`${key} is required`)
    return v
  }
  const botOnly = (key: string): string => (required === 'bot' ? need(key) : (env[key]?.trim() ?? ''))
  const key = botOnly('XBOT_PRIVATE_KEY')
  if (key && !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error('XBOT_PRIVATE_KEY must be a 32-byte hex key')
  const rpcUrls = parseRpcUrls(env.RPC_URL)
  const rpcUrl = rpcUrls[0]!
  const network = resolveLaunchpadNetwork({
    network: env.LAUNCHPAD_NETWORK,
    chainId: env.CHAIN_ID,
    rpcUrl,
    explorerUrl: env.EXPLORER_URL,
  })
  const wei = (k: string, fallback: bigint): bigint => {
    const v = env[k]?.trim()
    if (!v) return fallback
    if (!/^\d+$/.test(v)) throw new Error(`${k} must be an integer (wei)`)
    return BigInt(v)
  }
  const defaultImage = env.XBOT_DEFAULT_IMAGE?.trim() || undefined
  if (defaultImage && !/^ipfs:\/\/\S+$/.test(defaultImage))
    throw new Error('XBOT_DEFAULT_IMAGE must be an ipfs:// URI')
  return {
    enabled: flag(env, 'XBOT_ENABLED', false),
    dryRun: flag(env, 'XBOT_DRY_RUN', false),
    x: {
      consumerKey: need('X_CONSUMER_KEY'),
      consumerSecret: need('X_CONSUMER_SECRET'),
      accessToken: need('X_ACCESS_TOKEN'),
      accessTokenSecret: need('X_ACCESS_TOKEN_SECRET'),
      bearerToken: env.X_BEARER_TOKEN?.trim() || undefined,
      botUserId: env.X_BOT_USER_ID?.trim() || undefined,
      botHandle: env.X_BOT_HANDLE?.trim().replace(/^@/, '') || undefined,
    },
    anthropicApiKey: botOnly('ANTHROPIC_API_KEY'),
    model: env.XBOT_MODEL?.trim() || DEFAULT_MODEL,
    privy: {
      ...(required === 'resolve' ? { appId: need('PRIVY_APP_ID'), appSecret: need('PRIVY_APP_SECRET') } : { appId: botOnly('PRIVY_APP_ID'), appSecret: botOnly('PRIVY_APP_SECRET') }),
      verificationKey: env.PRIVY_VERIFICATION_KEY?.trim() || undefined,
    },
    pinataJwt: botOnly('PINATA_JWT'),
    privateKey: key as `0x${string}`,
    databaseUrl: botOnly('DATABASE_URL'),
    rpcUrl,
    rpcUrls,
    network,
    indexerUrl: env.INDEXER_URL?.trim().replace(/\/$/, '') || undefined,
    siteUrl: (env.SITE_URL?.trim() || DEFAULT_SITE_URL).replace(/\/$/, ''),
    pollMs: num(env, 'XBOT_POLL_MS', 15_000),
    pushIntervalMs: num(env, 'XBOT_PUSH_INTERVAL_HOURS', 6) * 3_600_000,
    pushMinWei: wei('XBOT_PUSH_MIN_WEI', 10n ** 15n),
    gasGiftWei: wei('XBOT_GAS_GIFT_WEI', 5n * 10n ** 14n),
    dailyBudgetWei: wei('XBOT_DAILY_BUDGET_WEI', DEFAULT_DAILY_BUDGET_WEI),
    minBalanceWei: wei('XBOT_MIN_BALANCE_WEI', DEFAULT_MIN_BALANCE_WEI),
    defaultImage,
    internalToken: env.XBOT_INTERNAL_TOKEN?.trim() || undefined,
    resolvePerHour: num(env, 'XRESOLVE_MAX_PER_HOUR', 600),
    resolvePerCallerHour: num(env, 'XRESOLVE_MAX_PER_CALLER_HOUR', 20),
    signinPerHour: num(env, 'XSIGNIN_MAX_PER_HOUR', 3_000),
    signinPerCallerHour: num(env, 'XSIGNIN_MAX_PER_CALLER_HOUR', 30),
    port: num(env, 'PORT', 8080),
    limits: loadLimits(env),
    points: loadPointsConfig(env),
    buildersEnabled: flag(env, 'BUILDERS_ENABLED', true),
  }
}

/** Safe to log: no secret values, only whether they are set. */
export function describeConfig(c: Config): Record<string, unknown> {
  return {
    enabled: c.enabled,
    dryRun: c.dryRun,
    network: c.network.network,
    chainId: c.network.chain.id,
    botHandle: c.x.botHandle,
    botUserId: c.x.botUserId,
    model: c.model,
    indexer: !!c.indexerUrl,
    siteUrl: c.siteUrl,
    pollMs: c.pollMs,
    gasGiftWei: c.gasGiftWei,
    dailyBudgetWei: c.dailyBudgetWei,
    minBalanceWei: c.minBalanceWei,
    defaultImage: c.defaultImage,
    limits: c.limits,
    buildersEnabled: c.buildersEnabled,
    points: {
      enabled: c.points.enabled,
      intervalMs: c.points.intervalMs,
      seasons: Object.fromEntries(c.points.seasons),
      excluded: c.points.excluded.length,
      viewsSchema: c.points.viewsSchema,
      alerts: !!c.points.alertWebhookUrl,
    },
    configured: {
      X_CONSUMER_SECRET: !!c.x.consumerSecret,
      X_ACCESS_TOKEN_SECRET: !!c.x.accessTokenSecret,
      X_BEARER_TOKEN: !!c.x.bearerToken,
      ANTHROPIC_API_KEY: !!c.anthropicApiKey,
      PRIVY_APP_SECRET: !!c.privy.appSecret,
      PRIVY_VERIFICATION_KEY: !!c.privy.verificationKey,
      PINATA_JWT: !!c.pinataJwt,
      XBOT_PRIVATE_KEY: !!c.privateKey,
      XBOT_INTERNAL_TOKEN: !!c.internalToken,
      POINTS_ADMIN_TOKEN: !!c.points.adminToken,
    },
  }
}
