// One read-only cycle: what the keeper would write now, with no key and no transaction. It reads the same config as the
// service (INDEXER_URL, KEEPER_* …), simulates the would-be call as the factory's current priceUpdater (or the owner
// while there is none) and prints one line per quote and the call. Nothing is signed or sent: the chain module has no
// key, and dry run is forced on.
//   INDEXER_URL=https://api.ballast.exchange pnpm --filter @ballast/keeper plan
import { getLaunchpadDeployment, launchFactoryAbi } from '@ballast/sdk'
import { createPublicClient, http, zeroAddress, type Address } from 'viem'
import { createKeeperChain } from './chain.ts'
import { loadConfig } from './config.ts'
import { createKeeper } from './keeper.ts'
import { errText, log, silent } from './log.ts'
import { chainlinkReader, coinbaseSpot, readEthUsd } from './prices.ts'
import { indexerQuotes } from './quotes.ts'
import { keeperSettings } from './setup.ts'

async function plan() {
  const cfg = loadConfig({ ...process.env, KEEPER_PRIVATE_KEY: '' })
  const deployment = getLaunchpadDeployment(cfg.network.chain.id)
  if (!deployment) throw new Error(`no launchpad deployment for chain ${cfg.network.chain.id}`)
  const pub = createPublicClient({ chain: cfg.network.chain, transport: http(cfg.rpcUrl, { timeout: 20_000 }) })
  const f = { address: deployment.factory, abi: launchFactoryAbi } as const
  const [updater, owner] = await Promise.all([
    pub.readContract({ ...f, functionName: 'priceUpdater' }),
    pub.readContract({ ...f, functionName: 'owner' }),
  ])
  const as: Address = updater !== zeroAddress ? updater : owner
  const chain = createKeeperChain({
    rpcUrl: cfg.rpcUrl,
    chain: cfg.network.chain,
    simulateAs: as,
    factory: deployment.factory,
    maxFeeWei: cfg.maxFeeWei,
  })
  const readers = cfg.l1RpcUrls.map((u) => chainlinkReader(u))
  const spot = coinbaseSpot()
  // the clock starts one min gap back, so the plan is not held by the wait a fresh start normally has
  const clock = { now: Date.now() - cfg.policy.minGapS * 1000 }
  const keeper = createKeeper({
    chain,
    prices: () => readEthUsd({ chainlink: readers, spot, nowS: () => Math.floor(Date.now() / 1000) }),
    discover: cfg.indexerUrl ? indexerQuotes(cfg.indexerUrl) : undefined,
    alert: async () => {},
    log: process.env.KEEPER_PLAN_LOG ? log : silent,
    now: () => clock.now,
    settings: { ...keeperSettings(cfg, deployment.weth), dryRun: true, requireUpdater: false },
  })
  clock.now = Date.now()
  const r = await keeper.cycle()
  const out = {
    factory: deployment.factory,
    simulatedAs: as,
    priceUpdater: updater,
    indexer: cfg.indexerUrl ?? null,
    outcome: r.outcome,
    // a fresh process owes the day's run, so the plan shows what the daily re-centre would write now
    daily: r.daily ?? false,
    quotes: r.decisions.map((d) => ({
      quote: d.quote,
      address: d.address,
      usd: d.price?.ok ? d.price.usd : null,
      source: d.price?.ok ? d.price.source : d.price ? `${d.price.reason}: ${d.price.detail}` : null,
      targetMcapUsd: d.targetMcapUsd,
      ...(d.recentered ? { recentered: true } : {}),
      ...d.decision,
    })),
    wouldSend: r.updates.length
      ? {
          fn: r.updates.length === 1 ? 'setQuoteStartTick' : 'batchSetQuoteStartTicks',
          simulated: 'ok',
          args: r.updates.map((u) => ({ quote: u.quote, tick: u.tick, expectedRevision: u.expectedRevision })),
        }
      : null,
  }
  console.log(JSON.stringify(out, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2))
}

plan().catch((e) => {
  console.error(`plan failed: ${errText(e)}`)
  process.exit(1)
})
