import { encodeAbiParameters, keccak256, type Address, type Hex } from 'viem'

// StateView / V4Quoter / PoolManager ABIs are generated from our v4 lib (src/generated/abis.ts).
export { stateViewAbi, v4QuoterAbi, poolManagerAbi } from './generated/abis.ts'

/** Uniswap v4 PoolKey (currency0 < currency1; native ETH is address(0), so it is always currency0). */
export interface PoolKey {
  currency0: Address
  currency1: Address
  fee: number
  tickSpacing: number
  hooks: Address
}

const poolKeyAbi = [
  {
    type: 'tuple',
    components: [
      { name: 'currency0', type: 'address' },
      { name: 'currency1', type: 'address' },
      { name: 'fee', type: 'uint24' },
      { name: 'tickSpacing', type: 'int24' },
      { name: 'hooks', type: 'address' },
    ],
  },
] as const

/** v4 `PoolId` = keccak256(abi.encode(PoolKey)). */
export function poolIdOf(key: PoolKey): Hex {
  return keccak256(encodeAbiParameters(poolKeyAbi, [key]))
}

/** Chainlink aggregator (ETH/USD on Ethereum mainnet, display only). */
export const aggregatorAbi = [
  {
    type: 'function',
    name: 'latestRoundData',
    stateMutability: 'view',
    inputs: [],
    outputs: [
      { name: 'roundId', type: 'uint80' },
      { name: 'answer', type: 'int256' },
      { name: 'startedAt', type: 'uint256' },
      { name: 'updatedAt', type: 'uint256' },
      { name: 'answeredInRound', type: 'uint80' },
    ],
  },
  {
    type: 'function',
    name: 'getRoundData',
    stateMutability: 'view',
    inputs: [{ name: 'roundId', type: 'uint80' }],
    outputs: [
      { name: 'roundId', type: 'uint80' },
      { name: 'answer', type: 'int256' },
      { name: 'startedAt', type: 'uint256' },
      { name: 'updatedAt', type: 'uint256' },
      { name: 'answeredInRound', type: 'uint80' },
    ],
  },
] as const

/**
 * ETH/USD for display on the launchpad site (dollar figures only; nothing on-chain uses it). GIWA has no price feed,
 * so it is read from Chainlink's ETH/USD aggregator on Ethereum mainnet through a public RPC, by the indexer once a
 * minute (the site reads /prices) or by the browser as a fallback.
 */
export const ETH_USD_PRICE_RPC = 'https://ethereum-rpc.publicnode.com'

/** The Ethereum mainnet RPC to read `ETH_USD_PRICE_FEED` through: the caller's own endpoint when it gives one (an
 *  http(s) URL), otherwise the public default `ETH_USD_PRICE_RPC`. */
export function ethUsdPriceRpcUrl(override?: string | null): string {
  const url = override?.trim()
  return url && /^https?:\/\//.test(url) ? url : ETH_USD_PRICE_RPC
}
export const ETH_USD_PRICE_FEED = '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419' as const
