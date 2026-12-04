import { createConfig, factory } from 'ponder'
import { fallback, getAbiItem, http, zeroAddress } from 'viem'
import {
  announcementRegistryAbi,
  bankrFactoryEventsAbi,
  bankrLedgerEventsAbi,
  bankrTokenEventsAbi,
  dividendAbi,
  feeEscrowAbi,
  getLaunchpadDeployment,
  launchFactoryAbi,
  launchHookAbi,
  launchTokenAbi,
  resolveLaunchpadNetwork,
  shieldRouterAbi,
  wrapperFactoryAbi,
} from '@rdctd/sdk'

// Rdctd launchpad on Base. PONDER_CHAIN = base-sepolia (84532, default) or base (8453).
//
// The RPC variable (BASE_SEPOLIA_RPC_URL or BASE_RPC_URL) may list several endpoints, comma separated, in order of
// preference: the first that answers is used and the next only when it fails. The indexer is the project's steady RPC
// consumer (every block, around the clock), so a free public endpoint can go first and a paid one behind it, used
// only while the public one is down or rate limiting.
const target = process.env.PONDER_CHAIN || 'base-sepolia'
const urls = (v: string | undefined) => (v ?? '').split(',').map((x) => x.trim()).filter(Boolean)
const { chain: resolved, isTestnet } = resolveLaunchpadNetwork({ network: target })
const chainId = resolved.id
const configured = urls(isTestnet ? process.env.BASE_SEPOLIA_RPC_URL : process.env.BASE_RPC_URL)
const endpoints = configured.length ? configured : [resolved.rpcUrls.default.http[0]!]
const rpc = endpoints.length === 1 ? endpoints[0]! : fallback(endpoints.map((u) => http(u)), { rank: false })
// How often the chain head is asked for. Base and Base Sepolia produce a block every 200 ms (measured 2026-12-02),
// and every block is fetched on its own (one eth_getBlockByNumber, plus an eth_getLogs when its bloom matches something
// of ours): five or more requests a second, around the clock. The RPC must answer faster than a block comes, or the
// index falls further behind the head the longer it runs: the free public endpoint reached from far away does not
// (it lost about 0.3 blocks a second from a home connection); a dedicated endpoint near the server does. Watch
// /lag after any change of RPC or host.
const pollingInterval = Math.max(100, Number(process.env.POLL_MS ?? 200))

const found = getLaunchpadDeployment(chainId)
// Before a deployment exists (e.g. CI codegen) the config still builds; it just indexes nothing.
if (!found) console.warn(`no launchpad deployment for chain ${chainId} (contracts/deployments/launchpad/${chainId}.json)`)
const d = {
  factory: found?.factory ?? zeroAddress,
  hook: found?.hook ?? zeroAddress,
  escrow: found?.escrow ?? zeroAddress,
  announcements: found?.announcements ?? zeroAddress,
  shieldRouter: found?.shieldRouter ?? zeroAddress,
  incoWrapperFactory: found?.incoWrapperFactory ?? zeroAddress,
  bankrFactory: found?.bankrFactory ?? zeroAddress,
  bankrLedger: found?.bankrLedger ?? zeroAddress,
}
const startBlock = found?.startBlock ?? 0
const chain = target

const launched = getAbiItem({ abi: launchFactoryAbi, name: 'Launched' })
const dividendInitialized = getAbiItem({ abi: launchTokenAbi, name: 'DividendInitialized' })
const tokenLaunched = getAbiItem({ abi: bankrFactoryEventsAbi, name: 'TokenLaunched' })

export default createConfig({
  database: process.env.DATABASE_URL
    ? { kind: 'postgres', connectionString: process.env.DATABASE_URL }
    : { kind: 'pglite' },
  chains: {
    // A public RPC rate limits when the first sync asks for everything at once; a cap keeps the sync inside the limit
    // instead of retrying. A dedicated RPC can raise it.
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
    // The PoolManager is not here on purpose. It is the chain's shared one: its Swap and Initialize logs are every
    // Uniswap v4 pool's, and neither can be filtered by hook. The handlers read the one PoolManager log each hook log
    // belongs to out of that transaction's receipt instead (src/receipt.ts).
    //
    // Our own router into the confidential layer: who a wrap was for.
    ShieldRouter: { chain, abi: shieldRouterAbi, address: d.shieldRouter, startBlock },
    // The confidential layer's wrapper factory, shared with every other project: one log per wrapped ERC-20 on the
    // chain. The handler keeps only wrappers of our launches.
    WrapperFactory: { chain, abi: wrapperFactoryAbi, address: d.incoWrapperFactory, startBlock },

    // Launches on Bankr's contracts (Base; zero addresses elsewhere, src/bankr.ts). Every launch on every Bankr
    // launchpad, because the launchpad id is not an indexed argument and Ponder cannot filter children by one: the
    // handlers keep only ours. Measured on 2026-12-04, Bankr saw about 3 launches and 28 swaps an hour on Base, so
    // following all of them costs little; watch the sync if that grows by orders of magnitude.
    BankrFactory: { chain, abi: bankrFactoryEventsAbi, address: d.bankrFactory, startBlock },
    BankrToken: {
      chain,
      abi: bankrTokenEventsAbi,
      address: factory({ address: d.bankrFactory, event: tokenLaunched, parameter: 'token' }),
      startBlock,
    },
    BankrLedger: { chain, abi: bankrLedgerEventsAbi, address: d.bankrLedger, startBlock },
  },
})
