// Entry point: config, clients, then one cycle every KEEPER_INTERVAL_S. No database and no public port: /health is
// served on 127.0.0.1 for the container healthcheck only. Off by default: KEEPER_DRY_RUN defaults to 1 (decide,
// simulate and log, never send), and without KEEPER_PRIVATE_KEY the process stays up doing nothing.
import { createServer, type Server } from 'node:http'
import { getLaunchpadDeployment } from '@rdctd/sdk'
import { createPublicClient, http } from 'viem'
import { webhookAlert } from './alert.ts'
import { createKeeperChain } from './chain.ts'
import { describeConfig, loadConfig } from './config.ts'
import { createKeeper, type Keeper } from './keeper.ts'
import { errText, log } from './log.ts'
import { chainlinkReader, coinbaseSpot, readEthUsd } from './prices.ts'
import { keeperSettings } from './setup.ts'
import { indexerQuotes } from './quotes.ts'

let stopping = false
let wake: (() => void) | undefined
const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms)
    wake = () => {
      clearTimeout(t)
      resolve()
    }
  })

let server: Server | undefined
for (const sig of ['SIGTERM', 'SIGINT'] as const)
  process.on(sig, () => {
    // a second signal while a receipt wait is running exits at once; the revision guard makes a resend harmless
    if (stopping) process.exit(0)
    log('shutdown', { signal: sig })
    stopping = true
    server?.close()
    wake?.()
  })

let mode: 'starting' | 'disabled' | 'running' = 'starting'
let keeper: Keeper | undefined

function startHealth(port: number, host: string, intervalMs: number) {
  server = createServer((req, res) => {
    if (req.url !== '/health') return void res.writeHead(404).end()
    const last = keeper?.lastCycleOkMs()
    // three intervals without a completed cycle: RPC or price trouble that has outlasted the normal skip
    const fresh = mode !== 'running' || (last !== undefined && Date.now() - last < 3 * intervalMs)
    res
      .writeHead(fresh ? 200 : 503, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ mode, lastCycleOk: last, inFlight: keeper?.inFlight()?.hash }))
  }).listen(port, host)
}

async function main() {
  const cfg = loadConfig()
  log('config', describeConfig(cfg))
  const intervalMs = cfg.intervalS * 1000
  startHealth(cfg.port, cfg.healthHost, intervalMs)
  if (!cfg.privateKey) {
    mode = 'disabled'
    log('disabled', { hint: 'set KEEPER_PRIVATE_KEY (a dedicated key, made priceUpdater by the owner)' })
    while (!stopping) await sleep(3_600_000)
    return
  }

  const chainId = cfg.network.chain.id
  const deployment = getLaunchpadDeployment(chainId)
  if (!deployment) throw new Error(`no launchpad deployment for chain ${chainId}`)
  const remoteId = await createPublicClient({ transport: http(cfg.rpcUrl, { timeout: 20_000 }) }).getChainId()
  if (remoteId !== chainId) throw new Error(`RPC_URL serves chain ${remoteId}, expected ${chainId}`)

  const chain = createKeeperChain({
    rpcUrl: cfg.rpcUrl,
    chain: cfg.network.chain,
    privateKey: cfg.privateKey,
    factory: deployment.factory,
    maxFeeWei: cfg.maxFeeWei,
  })
  const readers = cfg.priceRpcUrls.map((u) => chainlinkReader(u))
  const spot = coinbaseSpot()
  keeper = createKeeper({
    chain,
    prices: () => readEthUsd({ chainlink: readers, spot, nowS: () => Math.floor(Date.now() / 1000) }),
    alert: webhookAlert(cfg.alertWebhookUrl, log),
    log,
    now: Date.now,
    discover: cfg.indexerUrl ? indexerQuotes(cfg.indexerUrl) : undefined,
    settings: keeperSettings(cfg, deployment.weth),
  })
  if (!cfg.indexerUrl) log('hint', { indexer: 'INDEXER_URL unset: only ETH, WETH and fixedUsd quotes are priced' })
  mode = 'running'
  log('started', { keeper: chain.address, factory: deployment.factory, dryRun: cfg.dryRun })

  while (!stopping) {
    try {
      const r = await keeper.cycle()
      log('cycle', { outcome: r.outcome, sent: r.sent })
    } catch (e) {
      // cycle() handles its own failures; this is a bug guard so the loop never dies
      log('cycle.error', { error: errText(e) })
    }
    if (!stopping) await sleep(intervalMs)
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    log('fatal', { error: errText(e) })
    process.exit(1)
  })
