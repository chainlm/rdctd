import { ethUsdPriceRpcUrl, getLaunchpadDeployment, hasShield, resolveLaunchpadNetwork, type LaunchpadDeployment } from '@rdctd/sdk'
import { zeroAddress, zeroHash } from 'viem'

// The site runs on Base Sepolia unless a build sets NEXT_PUBLIC_NETWORK=base.
const resolved = resolveLaunchpadNetwork({
  network: process.env.NEXT_PUBLIC_NETWORK,
  rpcUrl: process.env.NEXT_PUBLIC_RPC_URL,
  preconfRpcUrl: process.env.NEXT_PUBLIC_PRECONF_RPC_URL,
})
export const NETWORK = resolved.network
export const IS_TESTNET = resolved.isTestnet
/** The chain the site reads and writes through: the Flashblocks RPC where one is usable (transactions confirm in
 *  ~200 ms instead of a 2 s block), the plain RPC otherwise. */
export const CHAIN = resolved.preconfChain
export const BASE_CHAIN = resolved.chain
// `||`, not `??`: a build may pass an empty NEXT_PUBLIC_* (an unset CI variable), which must mean the default
export const INDEXER_URL = process.env.NEXT_PUBLIC_INDEXER_URL || 'http://localhost:42069'
export const RPC_URL = CHAIN.rpcUrls.default.http[0]!
/** More public RPC endpoints the browser may fall back to, comma separated (NEXT_PUBLIC_RPC_FALLBACKS). Browsers only
 *  ever get public endpoints: a NEXT_PUBLIC_ value ships to every visitor, so a paid key must never be put here. */
export const RPC_FALLBACKS = (process.env.NEXT_PUBLIC_RPC_FALLBACKS || '')
  .split(',')
  .map((x) => x.trim())
  .filter((x) => /^https?:\/\//.test(x))
export const WALLETCONNECT_PROJECT_ID = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID || ''
export const PINATA_GATEWAY = process.env.NEXT_PUBLIC_PINATA_GATEWAY || 'gateway.pinata.cloud'
export const EXPLORER = BASE_CHAIN.blockExplorers?.default.url ?? ''
export const SITE_NAME = 'Rdctd'
export const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || 'https://rdctd.fun'
/** The site is closed while the launchpad moves to Bankr's contracts (2026-12-03): every page shows /soon, without the
 *  header, the wallet or the consent dialog. NEXT_PUBLIC_SITE_MODE=live opens it again (set at build time). */
export const COMING_SOON = process.env.NEXT_PUBLIC_SITE_MODE !== 'live'

const EMPTY: LaunchpadDeployment = {
  chainId: CHAIN.id,
  startBlock: 0,
  factory: zeroAddress,
  hook: zeroAddress,
  escrow: zeroAddress,
  tokenDeployer: zeroAddress,
  dividendImpl: zeroAddress,
  dividendDeployer: zeroAddress,
  claimHelper: zeroAddress,
  operationsLib: zeroAddress,
  announcements: zeroAddress,
  swapRouter: zeroAddress,
  launchBuyAdapter: zeroAddress,
  shieldRouter: zeroAddress,
  incoWrapperFactory: zeroAddress,
  incoCommonVault: zeroAddress,
  sanctionsOracle: zeroAddress,
  poolManager: zeroAddress,
  stateView: zeroAddress,
  quoter: zeroAddress,
  weth: zeroAddress,
  usdc: zeroAddress,
  genesis: zeroAddress,
  genesisPoolId: zeroHash,
  admin: zeroAddress,
  treasury: zeroAddress,
  priceUpdater: zeroAddress,
  deployer: zeroAddress,
}
/** The launchpad on this chain, or undefined while none is deployed (the SDK has no JSON for it yet). */
export const LAUNCHPAD: LaunchpadDeployment | undefined = getLaunchpadDeployment(CHAIN.id)
/** Every address of the deployment; all zero when there is none, so reads stay typed (they are disabled then). */
export const DEPLOYMENT: LaunchpadDeployment = LAUNCHPAD ?? EMPTY
export const DEPLOYED = !!LAUNCHPAD && LAUNCHPAD.factory !== zeroAddress
/** Trading goes through our SwapRouter; the creator's first buy through the LaunchBuyAdapter. */
export const SWAP_READY = DEPLOYED && DEPLOYMENT.swapRouter !== zeroAddress
/** Buy & redact, Redact and Reveal need the shield router and the wrapper factory. */
export const SHIELD_READY = DEPLOYED && hasShield(DEPLOYMENT)

/** A public Base mainnet RPC for the ETH/USD display price (Chainlink's aggregator), NEXT_PUBLIC_PRICE_RPC_URL;
 *  optional. The browser only calls it when the indexer cannot answer `/prices`. */
export const PRICE_RPC_URL = ethUsdPriceRpcUrl(process.env.NEXT_PUBLIC_PRICE_RPC_URL)
