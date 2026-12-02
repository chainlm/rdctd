import { createConfig, factory } from 'ponder'
import { fallback, getAbiItem, http, zeroAddress, type Address } from 'viem'
import {
  announcementRegistryAbi,
  dividendAbi,
  feeEscrowAbi,
  getLaunchpadDeployment,
  launchFactoryAbi,
  launchHookAbi,
  launchTokenAbi,
  poolManagerAbi,
  resolveLaunchpadNetwork,
} from '@ballast/sdk'

// Ballast launchpad on GIWA. PONDER_CHAIN = giwa-sepolia (91342, default) or giwa (mainnet, not live yet: its chain
// id and RPC come from GIWA_CHAIN_ID and GIWA_RPC_URL once they exist, see docs/MAINNET.md).
//
// The RPC variable may list several endpoints, comma separated, in order of preference: the first that answers is
// used and the next only when it fails. The indexer is the project's steady RPC consumer (every block, around the
// clock), so the free public endpoint goes first and a paid one behind it, used only while the public one is down or
// rate limiting.
const target = process.env.PONDER_CHAIN ?? 'giwa-sepolia'
const urls = (v: string | undefined) => (v ?? '').split(',').map((x) => x.trim()).filter(Boolean)
const { chain: resolved } = resolveLaunchpadNetwork({
  network: target,
  chainId: process.env.GIWA_CHAIN_ID,
  rpcUrl: urls(process.env.GIWA_RPC_URL)[0],
  // the indexer never links to an explorer
  explorerUrl: process.env.GIWA_EXPLORER_URL ?? 'https://explorer.invalid',
})
const chainId = resolved.id
const configured = urls(target === 'giwa-sepolia' ? process.env.GIWA_SEPOLIA_RPC_URL : process.env.GIWA_RPC_URL)
const endpoints = configured.length ? configured : [resolved.rpcUrls.default.http[0]!]
const rpc = endpoints.length === 1 ? endpoints[0]! : fallback(endpoints.map((u) => http(u)), { rank: false })
// How often the chain head is asked for. Blocks come every second; asking twice a second puts a block in the index
// (and on the site, through /live) about half a second after it is produced instead of up to two. Each poll is one
// eth_getBlockByNumber; a new block adds at most one eth_getLogs (skipped when its bloom matches nothing of ours), so
// this costs ~2–3 RPC requests a second at steady state, about one more than polling every 2 s (which fetches the
// skipped block by number anyway).
const pollingInterval = Math.max(500, Number(process.env.POLL_MS ?? 500))

type Deployment = { factory: Address; hook: Address; escrow: Address; announcements: Address; poolManager: Address; startBlock: number }
const found = getLaunchpadDeployment(chainId) as Partial<Deployment> | undefined
// Before the v2 deployment exists (e.g. CI codegen) the config still builds; it just indexes nothing. A deployment
// file without the v2 keys (the pre-v2 launchpad) counts as none.
const usable = !!found?.factory && !!found.hook && !!found.escrow && !!found.announcements && !!found.poolManager
if (!usable) console.warn(`no v2 launchpad deployment for chain ${chainId} (contracts/deployments/launchpad/${chainId}.json)`)
const d: Deployment = usable
  ? (found as Deployment)
  : { factory: zeroAddress, hook: zeroAddress, escrow: zeroAddress, announcements: zeroAddress, poolManager: zeroAddress, startBlock: 0 }
const startBlock = d.startBlock
const chain = target

const launched = getAbiItem({ abi: launchFactoryAbi, name: 'Launched' })
const dividendInitialized = getAbiItem({ abi: launchTokenAbi, name: 'DividendInitialized' })

export default createConfig({
  database: process.env.DATABASE_URL
    ? { kind: 'postgres', connectionString: process.env.DATABASE_URL }
    : { kind: 'pglite' },
  chains: {
    // The public GIWA RPC rate limits (429 "over rate limit") when the first sync asks for everything at once; a cap
    // keeps the sync inside the limit instead of retrying. A dedicated RPC (docs/MAINNET.md §7) can raise it.
    [chain]: { id: chainId, rpc, pollingInterval, maxRequestsPerSecond: Number(process.env.RPC_MAX_RPS ?? 20) },
  },
  contracts: {
    LaunchFactory: { chain, abi: launchFactoryAbi, address: d.factory, startBlock },
    LaunchHook: { chain, abi: launchHookAbi, address: d.hook, startBlock },
    FeeEscrow: { chain, abi: feeEscrowAbi, address: d.escrow, startBlock },
    AnnouncementRegistry: { chain, abi: announcementRegistryAbi, address: d.announcements, startBlock },
    // one token per launch, found through the factory's Launched events (the token's own genesis logs come earlier
    // in the same transaction; Ponder matches children from their discovery block on, so those are included)
    LaunchToken: {
      chain,
      abi: launchTokenAbi,
      address: factory({ address: d.factory, event: launched, parameter: 'token' }),
      startBlock,
    },
    // Dividend tracker clones. Nothing the factory or a deployer emits names the clone, and a factory source cannot
    // itself be a factory child, so children come from the token's `DividendInitialized(dividendContract)` matched by
    // selector alone (any emitter). Only clones bound to one of our tokens count: the handlers drop logs from any
    // address that `LaunchToken:DividendInitialized` did not record (see src/index.ts).
    Dividend: {
      chain,
      abi: dividendAbi,
      address: factory({ event: dividendInitialized, parameter: 'dividendContract' }),
      startBlock,
    },
    // Prices and swap amounts (only the events with handlers are synced: Initialize and Swap). A pool id filter would
    // need every launch's id up front, so every pool's logs are read and the handlers keep only pools whose hook is
    // ours (Initialize) and that are recorded (Swap).
    PoolManager: { chain, abi: poolManagerAbi, address: d.poolManager, startBlock },
  },
})
