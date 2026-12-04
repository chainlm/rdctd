import { zeroAddress, type Address } from 'viem'
import { getLaunchpadDeployment } from '@rdctd/sdk'

/** The deployment keys the indexer uses (contracts/deployments/launchpad/<chainId>.json). Optional ones may be
 *  missing; a missing address reads as 0x0. */
export interface IndexerDeployment {
  factory: Address
  hook: Address
  escrow: Address
  poolManager: Address
  stateView: Address
  announcements: Address
  weth: Address
  genesis: Address
  shieldRouter: Address
  incoWrapperFactory: Address
  incoCommonVault: Address
  swapRouter: Address
  launchBuyAdapter: Address
  claimHelper: Address
  tokenDeployer: Address
  dividendDeployer: Address
  dividendImpl: Address
  treasury: Address
  startBlock: number
  /** On Bankr's contracts (Base): our launchpad's id there, Bankr's factory and fee ledger; 0 / 0x0 elsewhere. */
  bankrLaunchpadId: number
  bankrFactory: Address
  bankrLedger: Address
}

const KEYS = [
  'factory', 'hook', 'escrow', 'poolManager', 'stateView', 'announcements', 'weth', 'genesis', 'swapRouter',
  'launchBuyAdapter', 'claimHelper', 'tokenDeployer', 'dividendDeployer', 'dividendImpl', 'shieldRouter', 'incoWrapperFactory',
  'incoCommonVault', 'treasury', 'bankrFactory', 'bankrLedger',
] as const

const cache = new Map<number, IndexerDeployment>()

export function deployment(chainId: number): IndexerDeployment {
  const hit = cache.get(chainId)
  if (hit) return hit
  const raw = (getLaunchpadDeployment(chainId) ?? {}) as Record<string, unknown>
  const out = { startBlock: Number(raw.startBlock ?? 0), bankrLaunchpadId: Number(raw.bankrLaunchpadId ?? 0) } as IndexerDeployment
  for (const k of KEYS) out[k] = (typeof raw[k] === 'string' ? (raw[k] as string).toLowerCase() : zeroAddress) as Address
  cache.set(chainId, out)
  return out
}
