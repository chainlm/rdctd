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
  dojangGate: Address
  dojang: Address
  /** Dojang attester ids (bytes32 hex). */
  attesters: string[]
  poolManager: Address
  stateView: Address
  quoter: Address
  weth: Address
  /** The BALLAST platform token and its pool. */
  ballast: Address
  ballastPoolId: Hex
  admin: Address
  treasury: Address
  /** The keeper's wallet the deploy set as priceUpdater (zero on a deployment without one). Not checked: older
   *  deployment files may lack it. */
  priceUpdater?: Address
  deployer: Address
  startBlock: number
  chainId: number
}

const ADDRESS_KEYS = [
  'factory', 'hook', 'escrow', 'tokenDeployer', 'dividendImpl', 'dividendDeployer', 'claimHelper', 'operationsLib',
  'announcements', 'swapRouter', 'launchBuyAdapter', 'dojangGate', 'dojang', 'poolManager', 'stateView', 'quoter',
  'weth', 'ballast', 'admin', 'treasury', 'deployer',
] as const satisfies readonly (keyof LaunchpadDeployment)[]

const isHex = (v: unknown, bytes: number) => typeof v === 'string' && new RegExp(`^0x[0-9a-fA-F]{${bytes * 2}}$`).test(v)

/** Missing keys of a raw deployment JSON (empty when it has the v2 shape). */
export function launchpadDeploymentMissingKeys(raw: Record<string, unknown>): string[] {
  const missing: string[] = ADDRESS_KEYS.filter((k) => !isHex(raw[k], 20))
  if (!isHex(raw.ballastPoolId, 32)) missing.push('ballastPoolId')
  if (!Array.isArray(raw.attesters)) missing.push('attesters')
  if (!Number.isSafeInteger(Number(raw.startBlock))) missing.push('startBlock')
  if (!Number.isSafeInteger(Number(raw.chainId))) missing.push('chainId')
  return missing
}

const warned = new Set<number>()

/** The deployment on `chainId`, or undefined when there is none or its JSON predates the v2 launchpad (then a
 *  one-time console warning names the missing keys). */
export function getLaunchpadDeployment(chainId: number): LaunchpadDeployment | undefined {
  const raw = launchpadDeploymentsJson[String(chainId)]
  if (!raw) return undefined
  const missing = launchpadDeploymentMissingKeys(raw)
  if (missing.length) {
    if (!warned.has(chainId)) {
      warned.add(chainId)
      console.warn(`launchpad deployment ${chainId} is not a v2 deployment (missing: ${missing.join(', ')})`)
    }
    return undefined
  }
  return {
    ...(raw as unknown as LaunchpadDeployment),
    attesters: (raw.attesters as unknown[]).map(String),
    startBlock: Number(raw.startBlock),
    chainId: Number(raw.chainId),
  }
}
