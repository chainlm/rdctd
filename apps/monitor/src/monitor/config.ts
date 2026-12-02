// Monitor settings from the environment. Read-only by construction: no key is read here, only addresses, URLs and
// thresholds. The network comes from the same variables as the bot (LAUNCHPAD_NETWORK, CHAIN_ID, EXPLORER_URL,
// RPC_URL) and the contract addresses from the deployment JSON (contracts/deployments/launchpad/<chainId>.json).
import {
  getLaunchpadDeployment,
  resolveLaunchpadNetwork,
  type LaunchpadDeployment,
  type ResolvedLaunchpadNetwork,
} from '@ballast/sdk'
import { getAddress, isAddress, zeroAddress, type Address } from 'viem'
import { parseRpcUrls } from '../rpc.ts'

export const DEFAULT_SITE_URL = 'https://ballast.exchange'

export interface HttpCheck {
  name: string
  url: string
}

export interface MonitorConfig {
  enabled: boolean
  /** Alerts are printed (log line `monitor.alert` plus the text) instead of posted. */
  dryRun: boolean
  /** Generic JSON POST `{text, content}` (the keeper's format). Unset: alerts are only logged. */
  webhookUrl?: string
  network: ResolvedLaunchpadNetwork
  deployment: LaunchpadDeployment
  /** Ordered list: the next URL is used only while the previous one fails. */
  rpcUrls: string[]
  explorerUrl?: string
  /** The cursor lives in ballast_app.xbot_state; unset (local runs) = in memory. */
  databaseUrl?: string
  pollMs: number
  confirmations: number
  /** Blocks per eth_getLogs. Small by default: some RPC plans refuse more than ~10 (a refusal halves it anyway). */
  maxBlockRange: number
  /** Ranges scanned per poll while catching up after downtime. */
  maxRangesPerPoll: number
  /** Where a first start (no cursor yet) begins: a block, or `deploy` (the deployment's startBlock); unset = the
   *  current safe head (nothing old is replayed). Ignored once a cursor exists. */
  fromBlock?: bigint
  expected: {
    owner: Address
    /** Unset: whatever the factory's priceUpdater is at the moment. */
    updater?: Address
    /** The protocol fee recipient the tax policy should name. */
    treasury?: Address
    /** Other senders that count as expected (a second owner wallet, the keeper's wallet, ...). */
    trusted: Address[]
  }
  watchDividends: boolean
  maxAlertsPerHour: number
  healthMs: number
  stateMs: number
  /** A check has to fail this long before its alert. */
  downForMs: number
  maxLagS: number
  lagForMs: number
  /** While a problem lasts, one reminder per this long. */
  remindMs: number
  checks: HttpCheck[]
  /** `/lag` of the indexer API; unset = no lag check. */
  lagUrl?: string
  /** Pinged (GET) every heartbeatMs while the monitor runs: a dead-man switch outside the server. */
  heartbeatUrl?: string
  heartbeatMs: number
  /** Scan up to the head once and exit (the CLI). */
  once: boolean
}

type Env = Record<string, string | undefined>

const num = (env: Env, key: string, fallback: number, min = 0): number => {
  const v = env[key]?.trim()
  if (v === undefined || v === '') return fallback
  const n = Number(v)
  if (!Number.isFinite(n) || n < min) throw new Error(`${key} must be a number >= ${min}`)
  return n
}

/** Unset or empty = the fallback; anything but 0/false/no/off is on. */
const flag = (env: Env, key: string, fallback: boolean): boolean => {
  const v = env[key]?.trim().toLowerCase()
  if (!v) return fallback
  return !(v === '0' || v === 'false' || v === 'no' || v === 'off')
}

const isHttp = (u: string) => /^https?:\/\/\S+$/.test(u)

function address(env: Env, key: string): Address | undefined {
  const v = env[key]?.trim()
  if (!v) return undefined
  if (!isAddress(v, { strict: false })) throw new Error(`${key} must be an address`)
  return getAddress(v)
}

function addressList(env: Env, key: string): Address[] {
  return (env[key] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      if (!isAddress(s, { strict: false })) throw new Error(`${key}: ${s} is not an address`)
      return getAddress(s)
    })
}

/** `name=url,name=url`. */
export function parseChecks(raw: string, key = 'MONITOR_CHECKS'): HttpCheck[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((part) => {
      const i = part.indexOf('=')
      const name = i > 0 ? part.slice(0, i).trim() : ''
      const url = i > 0 ? part.slice(i + 1).trim() : ''
      if (!/^[a-z0-9_-]{1,32}$/i.test(name) || !isHttp(url))
        throw new Error(`${key}: "${part}" is not name=http(s)://url`)
      return { name, url }
    })
}

export function loadMonitorConfig(env: Env = process.env): MonitorConfig {
  const rpcUrls = parseRpcUrls(env.MONITOR_RPC_URL?.trim() || env.RPC_URL, 'MONITOR_RPC_URL / RPC_URL')
  const network = resolveLaunchpadNetwork({
    network: env.LAUNCHPAD_NETWORK?.trim() || undefined,
    chainId: env.CHAIN_ID?.trim() || undefined,
    rpcUrl: rpcUrls[0],
    explorerUrl: env.EXPLORER_URL?.trim() || undefined,
  })
  const deployment = getLaunchpadDeployment(network.chain.id)
  if (!deployment) throw new Error(`no launchpad deployment for chain ${network.chain.id}`)

  const webhookUrl = env.ALERT_WEBHOOK_URL?.trim() || undefined
  if (webhookUrl && !/^https:\/\/\S+$/.test(webhookUrl))
    throw new Error('ALERT_WEBHOOK_URL must be an https URL')
  const heartbeatUrl = env.MONITOR_HEARTBEAT_URL?.trim() || undefined
  if (heartbeatUrl && !/^https:\/\/\S+$/.test(heartbeatUrl))
    throw new Error('MONITOR_HEARTBEAT_URL must be an https URL')

  const fromRaw = env.MONITOR_FROM_BLOCK?.trim().toLowerCase()
  if (fromRaw && fromRaw !== 'deploy' && !/^\d+$/.test(fromRaw))
    throw new Error('MONITOR_FROM_BLOCK must be a block number or "deploy"')

  const indexerUrl = env.INDEXER_URL?.trim().replace(/\/$/, '') || undefined
  const siteUrl = (env.SITE_URL?.trim() || DEFAULT_SITE_URL).replace(/\/$/, '')
  if (indexerUrl && !isHttp(indexerUrl)) throw new Error('INDEXER_URL must be an http(s) URL')
  const checksRaw = env.MONITOR_CHECKS?.trim()
  const checks: HttpCheck[] = checksRaw
    ? checksRaw.toLowerCase() === 'none'
      ? []
      : parseChecks(checksRaw)
    : [
        ...(indexerUrl ? [{ name: 'api', url: `${indexerUrl}/health` }] : []),
        // public, through Cloudflare and the proxy: a 502/504 there is what users see
        { name: 'site', url: `${siteUrl}/robots.txt` },
      ]
  const lagRaw = env.MONITOR_LAG_URL?.trim()
  const lagUrl =
    lagRaw?.toLowerCase() === 'none' ? undefined : lagRaw || (indexerUrl ? `${indexerUrl}/lag` : undefined)
  if (lagUrl && !isHttp(lagUrl)) throw new Error('MONITOR_LAG_URL must be an http(s) URL')

  const priceUpdater = deployment.priceUpdater
  const deployedUpdater =
    priceUpdater && isAddress(priceUpdater, { strict: false }) && priceUpdater.toLowerCase() !== zeroAddress
      ? getAddress(priceUpdater)
      : undefined

  return {
    enabled: flag(env, 'MONITOR_ENABLED', true),
    dryRun: flag(env, 'MONITOR_DRY_RUN', false),
    webhookUrl,
    network,
    deployment,
    rpcUrls,
    explorerUrl: network.chain.blockExplorers?.default.url.replace(/\/$/, ''),
    databaseUrl: env.DATABASE_URL?.trim() || undefined,
    pollMs: num(env, 'MONITOR_POLL_S', 60, 5) * 1000,
    confirmations: num(env, 'MONITOR_CONFIRMATIONS', 2),
    maxBlockRange: Math.floor(num(env, 'MONITOR_MAX_BLOCK_RANGE', 10, 1)),
    maxRangesPerPoll: num(env, 'MONITOR_MAX_RANGES_PER_POLL', 100, 1),
    fromBlock: fromRaw === 'deploy' ? BigInt(deployment.startBlock) : fromRaw ? BigInt(fromRaw) : undefined,
    expected: {
      owner: address(env, 'MONITOR_EXPECTED_OWNER') ?? getAddress(deployment.admin),
      updater: address(env, 'MONITOR_EXPECTED_UPDATER') ?? deployedUpdater,
      treasury: address(env, 'MONITOR_EXPECTED_TREASURY') ?? getAddress(deployment.treasury),
      trusted: addressList(env, 'MONITOR_TRUSTED_SENDERS'),
    },
    watchDividends: flag(env, 'MONITOR_WATCH_DIVIDENDS', true),
    maxAlertsPerHour: num(env, 'MONITOR_MAX_ALERTS_PER_HOUR', 30, 1),
    healthMs: num(env, 'MONITOR_HEALTH_S', 60, 5) * 1000,
    stateMs: num(env, 'MONITOR_STATE_S', 600, 30) * 1000,
    downForMs: num(env, 'MONITOR_DOWN_FOR_S', 180) * 1000,
    maxLagS: num(env, 'MONITOR_MAX_LAG_S', 120, 1),
    lagForMs: num(env, 'MONITOR_LAG_FOR_S', 300) * 1000,
    remindMs: num(env, 'MONITOR_REMIND_S', 21_600, 60) * 1000,
    checks,
    lagUrl,
    heartbeatUrl,
    heartbeatMs: num(env, 'MONITOR_HEARTBEAT_S', 300, 30) * 1000,
    once: flag(env, 'MONITOR_ONCE', false),
  }
}

/** The host of a URL (no path, query or credentials), or '?' when it does not parse. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return '?'
  }
}

/** An error's first line with every URL replaced by its host (RPC and webhook URLs carry keys). */
export function errText(e: unknown): string {
  const x = e as { shortMessage?: string; message?: string }
  const msg = x?.shortMessage || x?.message || String(e)
  return msg
    .split('\n')[0]!
    .replace(/https?:\/\/[^\s"')]+/g, (u) => `<${hostOf(u)}>`)
    .slice(0, 300)
}

/** Safe to log: URLs as their host only (RPC and webhook URLs carry keys). */
export function describeMonitorConfig(c: MonitorConfig): Record<string, unknown> {
  return {
    enabled: c.enabled,
    dryRun: c.dryRun,
    network: c.network.network,
    chainId: c.network.chain.id,
    factory: c.deployment.factory,
    rpcHosts: c.rpcUrls.map(hostOf),
    alertHost: c.webhookUrl ? hostOf(c.webhookUrl) : undefined,
    cursor: c.databaseUrl ? 'postgres' : 'memory',
    pollS: c.pollMs / 1000,
    confirmations: c.confirmations,
    maxBlockRange: c.maxBlockRange,
    expected: c.expected,
    watchDividends: c.watchDividends,
    checks: c.checks.map((k) => `${k.name}=${hostOf(k.url)}`),
    lag: c.lagUrl ? hostOf(c.lagUrl) : undefined,
    maxLagS: c.maxLagS,
    heartbeat: c.heartbeatUrl ? hostOf(c.heartbeatUrl) : undefined,
  }
}
