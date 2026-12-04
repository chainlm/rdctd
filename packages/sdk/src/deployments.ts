import type { Address, Hex } from 'viem'
import { launchpadDeploymentsJson } from './generated/deployments.ts'

/** One launchpad deployment, as written by contracts/script/DeployLaunchpad.s.sol to
 *  contracts/deployments/launchpad/<chainId>.json. */
export interface LaunchpadDeployment {
  /** Entry point: launches, quote registry, tax policy, creator rights. */
  factory: Address
  /** The single shared v4 hook of every launch pool (tax, fee slots, liquidity lock). */
  hook: Address
  /** Pull ledger of every fee (ERC-6909 claims held in the PoolManager). */
  escrow: Address
  /** CREATE2 deployer of launch tokens (the address token salts are mined against). */
  tokenDeployer: Address
  dividendImpl: Address
  dividendDeployer: Address
  claimHelper: Address
  /** Linked `LaunchOperations` library. */
  operationsLib: Address
  announcements: Address
  swapRouter: Address
  launchBuyAdapter: Address
  /** Buys into, and wraps into, the confidential token. Zero on a local chain without a wrapper factory. */
  shieldRouter: Address
  /** The confidential-token wrapper factory (one wrapper per ERC-20). Zero when there is none. */
  incoWrapperFactory: Address
  /** Holds the underlying of every wrapped token; excluded from dividends on every launch. Zero when there is none. */
  incoCommonVault: Address
  /** `isSanctioned(address)` oracle the shield router asks. Zero: the check is off. */
  sanctionsOracle: Address
  poolManager: Address
  stateView: Address
  quoter: Address
  weth: Address
  /** The second quote asset. Zero on a deployment without one. */
  usdc: Address
  /** The first launch, made by the deploy script, and its pool. */
  genesis: Address
  genesisPoolId: Hex
  admin: Address
  treasury: Address
  /** The keeper's wallet the deploy set as priceUpdater (zero on a deployment without one). */
  priceUpdater: Address
  deployer: Address
  startBlock: number
  chainId: number
  /** On a chain where launches run on Bankr's contracts (Base): our launchpad there, Bankr's factory (whose
   *  TokenLaunched announces every coin) and fee ledger (whose SwapFee prices every trade). Then `hook` is Bankr's hook
   *  and our own launchpad's keys (`factory`, `escrow`, `genesis`, …) are zero. Absent on our own deployments. */
  bankrLaunchpadId?: number
  bankrFactory?: Address
  bankrLedger?: Address
}

const ADDRESS_KEYS = [
  'factory', 'hook', 'escrow', 'tokenDeployer', 'dividendImpl', 'dividendDeployer', 'claimHelper', 'operationsLib',
  'announcements', 'swapRouter', 'launchBuyAdapter', 'shieldRouter', 'incoWrapperFactory', 'incoCommonVault',
  'sanctionsOracle', 'poolManager', 'stateView', 'quoter', 'weth', 'usdc', 'genesis', 'admin', 'treasury',
  'priceUpdater', 'deployer',
] as const satisfies readonly (keyof LaunchpadDeployment)[]

const isHex = (v: unknown, bytes: number) => typeof v === 'string' && new RegExp(`^0x[0-9a-fA-F]{${bytes * 2}}$`).test(v)

/** Keys a raw deployment JSON lacks or holds in the wrong shape (empty when it is complete). */
export function launchpadDeploymentMissingKeys(raw: Record<string, unknown>): string[] {
  const missing: string[] = ADDRESS_KEYS.filter((k) => !isHex(raw[k], 20))
  if (!isHex(raw.genesisPoolId, 32)) missing.push('genesisPoolId')
  if (!Number.isSafeInteger(Number(raw.startBlock))) missing.push('startBlock')
  if (!Number.isSafeInteger(Number(raw.chainId))) missing.push('chainId')
  return missing
}

const warned = new Set<number>()

/** The deployment on `chainId`, or undefined when there is none or its JSON is incomplete (then a one-time console
 *  warning names the missing keys). */
export function getLaunchpadDeployment(chainId: number): LaunchpadDeployment | undefined {
  const raw = launchpadDeploymentsJson[String(chainId)]
  if (!raw) return undefined
  const missing = launchpadDeploymentMissingKeys(raw)
  if (missing.length) {
    if (!warned.has(chainId)) {
      warned.add(chainId)
      console.warn(`launchpad deployment ${chainId} is incomplete (missing: ${missing.join(', ')})`)
    }
    return undefined
  }
  return {
    ...(raw as unknown as LaunchpadDeployment),
    startBlock: Number(raw.startBlock),
    chainId: Number(raw.chainId),
    ...(raw.bankrLaunchpadId !== undefined ? { bankrLaunchpadId: Number(raw.bankrLaunchpadId) } : {}),
  }
}
