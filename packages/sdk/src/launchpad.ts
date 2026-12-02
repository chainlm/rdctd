// Launchpad helpers: network resolution, launch pool keys and prices, token address mining, opening market cap and
// LaunchParams. Fee math lives in fees.ts; constants in constants.ts.
import { giwaSepolia, giwaSepoliaPreconf } from 'viem/chains'
import { chainConfig } from 'viem/op-stack'
import {
  bytesToHex,
  concatHex,
  defineChain,
  encodeAbiParameters,
  getAddress,
  getCreate2Address,
  hexToBytes,
  isAddressEqual,
  keccak256,
  zeroAddress,
  type Address,
  type Chain,
  type Hex,
} from 'viem'
import {
  BPS,
  LAUNCH_POOL_FEE,
  LAUNCH_SUPPLY,
  MAX_FEE_SLOTS,
  MAX_TICK,
  MIN_TICK,
  NATIVE_QUOTE,
  TICK_SPACING,
  TOKEN_ADDRESS_SUFFIX,
} from './constants.ts'
import { launchTokenDeployerAbi } from './generated/abis.ts'
import { poolIdOf, type PoolKey } from './pool.ts'
import type { FeeSlotInput, GenesisParams, LaunchParams, TaxConfiguration, TaxPolicy } from './types.ts'

/** GIWA Sepolia; the Flashblocks RPC confirms transactions in ~200 ms. */
export { giwaSepolia, giwaSepoliaPreconf }

/** Networks the launchpad runs on. `giwa` is GIWA mainnet, which has not launched: its chain id, RPC and explorer
 *  are not published yet, so whoever runs an app or service against it supplies them (docs/MAINNET.md). */
export type LaunchpadNetwork = 'giwa-sepolia' | 'giwa'

export interface LaunchpadNetworkEnv {
  /** `giwa-sepolia` (default) or `giwa`. */
  network?: string
  /** GIWA mainnet only: its chain id, RPC and explorer; the Flashblocks RPC is optional. */
  chainId?: string | number
  rpcUrl?: string
  explorerUrl?: string
  preconfRpcUrl?: string
}

export interface ResolvedLaunchpadNetwork {
  network: LaunchpadNetwork
  isTestnet: boolean
  chain: Chain
  /** The same chain through its Flashblocks RPC, when it has one (else `chain`). */
  preconfChain: Chain
}

/** The chain an app or service runs against. With nothing set this is GIWA Sepolia, exactly as before. Mainnet is
 *  opt-in and never guessed: every value must be given, and a testnet or local chain id is refused. */
export function resolveLaunchpadNetwork(env: LaunchpadNetworkEnv = {}): ResolvedLaunchpadNetwork {
  const network = env.network || 'giwa-sepolia'
  if (network === 'giwa-sepolia') {
    return { network, isTestnet: true, chain: giwaSepolia, preconfChain: giwaSepoliaPreconf }
  }
  if (network !== 'giwa') throw new Error(`unknown network "${network}" (giwa-sepolia | giwa)`)
  const id = Number(env.chainId)
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('GIWA mainnet: chain id is required')
  if (id === giwaSepolia.id || id === 31337) throw new Error(`GIWA mainnet: ${id} is a test chain id`)
  if (!env.rpcUrl) throw new Error('GIWA mainnet: RPC URL is required')
  if (!env.explorerUrl) throw new Error('GIWA mainnet: explorer URL is required')
  const explorer = env.explorerUrl.replace(/\/$/, '')
  const chain = defineChain({
    ...chainConfig,
    id,
    name: 'GIWA',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    blockTime: 1_000,
    rpcUrls: { default: { http: [env.rpcUrl] } },
    blockExplorers: { default: { name: 'Explorer', url: explorer, apiUrl: `${explorer}/api` } },
    contracts: {
      ...chainConfig.contracts,
      multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11' },
    },
  }) as Chain
  const preconfChain = env.preconfRpcUrl
    ? ({ ...chain, experimental_preconfirmationTime: 200, rpcUrls: { default: { http: [env.preconfRpcUrl] } } } as Chain)
    : chain
  return { network, isTestnet: false, chain, preconfChain }
}

// ---------------------------------------------------------------------------------------------------------------
// Launch pools
// ---------------------------------------------------------------------------------------------------------------

const Q96 = 2n ** 96n
const WAD = 10n ** 18n

/** A quote asset as the UI shows it. */
export interface QuoteAsset {
  address: Address
  symbol: string
  decimals: number
}
export const ETH_QUOTE: QuoteAsset = { address: NATIVE_QUOTE, symbol: 'ETH', decimals: 18 }

/** True when the quote sorts first in the pool (always for native ETH, which is address(0)). */
export function quoteIsCurrency0(quote: Address, token: Address): boolean {
  return BigInt(quote) < BigInt(token)
}

/** PoolKey of a launch (`LaunchOperations.create`): fee 0, the factory's tick spacing, hooks = LaunchHook. */
export function launchPoolKey(token: Address, quote: Address, hook: Address, tickSpacing: number = TICK_SPACING): PoolKey {
  const [currency0, currency1] = quoteIsCurrency0(quote, token) ? [quote, token] : [token, quote]
  return { currency0, currency1, fee: LAUNCH_POOL_FEE, tickSpacing, hooks: hook }
}

/** PoolId of a launch pool. */
export function launchPoolId(token: Address, quote: Address, hook: Address, tickSpacing: number = TICK_SPACING): Hex {
  return poolIdOf(launchPoolKey(token, quote, hook, tickSpacing))
}

/** Quote base units per 1e18 token base units (one whole 18-decimal token) at `sqrtPriceX96`. */
export function launchPoolPrice(sqrtPriceX96: bigint, quoteIs0: boolean): bigint {
  if (sqrtPriceX96 === 0n) return 0n
  // pool price = currency1 per currency0 = (sqrtP / 2^96)^2
  return quoteIs0
    ? (WAD * Q96 * Q96) / (sqrtPriceX96 * sqrtPriceX96)
    : (sqrtPriceX96 * sqrtPriceX96 * WAD) / (Q96 * Q96)
}

/** Price of one whole token in whole quote units (e.g. ETH per token), for display. */
export function launchPoolPriceInQuote(sqrtPriceX96: bigint, quoteIs0: boolean, quoteDecimals = 18, tokenDecimals = 18): number {
  if (sqrtPriceX96 === 0n) return 0
  const p = Number(sqrtPriceX96) / 2 ** 96
  const raw = quoteIs0 ? 1 / (p * p) : p * p // quote base units per token base unit
  return raw * 10 ** (tokenDecimals - quoteDecimals)
}

// ---------------------------------------------------------------------------------------------------------------
// Token address: salt scoping, CREATE2 prediction and the 0xcccc suffix miner
// ---------------------------------------------------------------------------------------------------------------

/** `keccak256(abi.encode(msg.sender, creatorSalt))`: the factory scopes every salt to the transaction sender (not
 *  `params.creator`), so a mined salt only works for the wallet that submits `createLaunch`. */
export function scopedLaunchSalt(sender: Address, creatorSalt: Hex): Hex {
  return keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }], [sender, creatorSalt]))
}

/** Token address `LaunchTokenDeployer` will CREATE2 for this sender and salt. `sender` is the wallet that submits
 *  `createLaunch` (msg.sender), which is not `params.creator` when the creator rights are given to another wallet at
 *  launch. `initCodeHash` is `factory.launchTokenInitCodeHash(params)` (it covers every GenesisParams field but not the
 *  salt, so one call is enough to mine locally) or `launchTokenInitCodeHash(...)` computed offline. */
export function predictLaunchToken(args: { deployer: Address; sender: Address; creatorSalt: Hex; initCodeHash: Hex }): {
  scopedSalt: Hex
  token: Address
} {
  const scopedSalt = scopedLaunchSalt(args.sender, args.creatorSalt)
  return { scopedSalt, token: getCreate2Address({ from: args.deployer, salt: scopedSalt, bytecodeHash: args.initCodeHash }) }
}

/** `LaunchOperations.tokenParams`: the GenesisParams the factory builds from LaunchParams. */
export function launchTokenGenesis(
  params: Pick<
    LaunchParams,
    'tokenName' | 'tokenSymbol' | 'tokenContractURI' | 'metadataEditable' | 'metadataKeys' | 'metadataValues' | 'taxConfiguration'
  >,
  ctx: { factory: Address; hook: Address; supply?: bigint },
): GenesisParams {
  return {
    factory: ctx.factory,
    dividendsEnabled: params.taxConfiguration.dividendAllocationShare !== 0,
    tokenName: params.tokenName,
    tokenSymbol: params.tokenSymbol,
    tokenContractURI: params.tokenContractURI,
    metadataAuthority: params.metadataEditable ? ctx.factory : zeroAddress,
    initialRecipient: ctx.hook,
    initialSupply: ctx.supply ?? LAUNCH_SUPPLY,
    metadataKeys: params.metadataKeys,
    metadataValues: params.metadataValues,
  }
}

const genesisAbi = launchTokenDeployerAbi.find((f) => f.type === 'function' && f.name === 'tokenInitCodeHash')!.inputs

/** `keccak256(LaunchToken.creationCode ++ abi.encode(genesis))`. `creationCode` must be the exact bytecode the
 *  deployed LaunchTokenDeployer embeds (same build); when unsure, ask the chain (`launchTokenInitCodeHash`). */
export function launchTokenInitCodeHash(creationCode: Hex, genesis: GenesisParams): Hex {
  return keccak256(concatHex([creationCode, encodeAbiParameters(genesisAbi, [genesis])]))
}

export interface MineSaltOptions {
  /** The wallet that will send `createLaunch` (msg.sender), since salts are scoped to the sender. Despite the name
   *  this is not `params.creator` when the creator rights are given to another wallet at launch: pass the sender. */
  creator: Address
  /** `LaunchTokenDeployer` address (the CREATE2 deployer). */
  deployer: Address
  initCodeHash: Hex
  /** Low 16 bits the address must end in. */
  suffix?: number
  /** First salt tried (default: random), then incremented as a 256-bit big-endian integer. */
  startSalt?: Hex
  /** Give up after this many attempts (default 2,000,000; a match takes 65,536 on average). */
  maxIterations?: number
}

export interface MinedSalt {
  creatorSalt: Hex
  scopedSalt: Hex
  token: Address
  /** Attempts used, including the match. */
  iterations: number
}

function randomSalt(): Uint8Array {
  const b = new Uint8Array(32)
  globalThis.crypto.getRandomValues(b)
  return b
}

/** A resumable miner: `run(n)` tries up to `n` more salts. Buffers are reused so one attempt is two keccaks. */
function createSaltMiner(o: MineSaltOptions) {
  const suffix = o.suffix ?? TOKEN_ADDRESS_SUFFIX
  if (!Number.isInteger(suffix) || suffix < 0 || suffix > 0xffff) throw new Error('suffix must be 16 bits')
  const hi = suffix >> 8
  const lo = suffix & 0xff
  // abi.encode(address, bytes32): 12 zero bytes, the address, then the salt.
  const inner = new Uint8Array(64)
  inner.set(hexToBytes(o.creator), 12)
  const salt = inner.subarray(32)
  salt.set(o.startSalt ? hexToBytes(o.startSalt) : randomSalt())
  // 0xff ++ deployer ++ scopedSalt ++ initCodeHash
  const outer = new Uint8Array(85)
  outer[0] = 0xff
  outer.set(hexToBytes(o.deployer), 1)
  outer.set(hexToBytes(o.initCodeHash), 53)
  let iterations = 0
  const increment = () => {
    for (let i = 31; i >= 0; i--) {
      salt[i] = (salt[i]! + 1) & 0xff
      if (salt[i] !== 0) return
    }
  }
  return {
    get iterations() {
      return iterations
    },
    run(n: number): MinedSalt | undefined {
      for (let k = 0; k < n; k++) {
        iterations++
        const scoped = keccak256(inner, 'bytes')
        outer.set(scoped, 21)
        const h = keccak256(outer, 'bytes')
        if (h[30] === hi && h[31] === lo) {
          return {
            creatorSalt: bytesToHex(salt.slice()),
            scopedSalt: bytesToHex(scoped),
            token: getAddress(bytesToHex(h.subarray(12))),
            iterations,
          }
        }
        increment()
      }
      return undefined
    },
  }
}

/** Mine a `creatorSalt` whose token address ends in the suffix (0xcccc) for the sending wallet `o.creator`.
 *  Synchronous; ~65k attempts on average.
 *  Returns undefined if `maxIterations` runs out. */
export function mineCreatorSalt(o: MineSaltOptions): MinedSalt | undefined {
  return createSaltMiner(o).run(o.maxIterations ?? 2_000_000)
}

/** Browser-friendly miner: works in batches and yields to the event loop between them, so the page stays
 *  responsive. Abort with `signal`; `onProgress` gets the attempt count after each batch. `creator` is the sending
 *  wallet (msg.sender of `createLaunch`), not the launch's `creator` when the rights go to another wallet. */
export async function mineCreatorSaltAsync(
  o: MineSaltOptions & { batch?: number; signal?: AbortSignal; onProgress?: (iterations: number) => void },
): Promise<MinedSalt | undefined> {
  const miner = createSaltMiner(o)
  const max = o.maxIterations ?? 2_000_000
  const batch = Math.max(1, o.batch ?? 4_096)
  while (miner.iterations < max) {
    o.signal?.throwIfAborted()
    const found = miner.run(Math.min(batch, max - miner.iterations))
    if (found) return found
    o.onProgress?.(miner.iterations)
    await new Promise((r) => setTimeout(r, 0))
  }
  return undefined
}

// ---------------------------------------------------------------------------------------------------------------
// Opening market cap <-> quote start tick
// ---------------------------------------------------------------------------------------------------------------

const LOG_TICK_BASE = Math.log(1.0001)

/** `LaunchFactoryCore._resolveAlignedStartTick`: the pool-frame start tick (negated when the token is currency1,
 *  truncated toward zero to the spacing). */
export function alignedStartTick(startTickToken0Frame: number, tokenIsCurrency0: boolean, tickSpacing = TICK_SPACING): number {
  const t = tokenIsCurrency0 ? startTickToken0Frame : -startTickToken0Frame
  return Math.trunc(t / tickSpacing) * tickSpacing + 0 // + 0 turns -0 into 0
}

export interface MarketCapInput {
  /** `factory.quoteConfig(quote).startTickToken0Frame`. */
  startTickToken0Frame: number
  /** token < quote; always false for native ETH. */
  tokenIsCurrency0?: boolean
  supply?: bigint
  quoteDecimals?: number
  /** USD per whole quote unit (e.g. ETH/USD). Omit for figures in the quote only. */
  quoteUsd?: number
  tickSpacing?: number
  tokenDecimals?: number
}

/**
 * Opening market cap of a launch. The whole supply sits single-sided from the aligned start tick outward, so the
 * first buy trades at the start tick: quote per token (base units) = 1.0001^startTick when the token is currency0,
 * 1.0001^-startTick when it is currency1 (the factory negates the token0-frame tick for that ordering). Either way
 * this is 1.0001^frame up to alignment, which is why one per-quote tick serves both orderings.
 */
export function openingMarketCap(i: MarketCapInput): {
  startTick: number
  priceInQuote: number
  marketCapInQuote: number
  marketCapUsd?: number
} {
  const spacing = i.tickSpacing ?? TICK_SPACING
  const tokenIs0 = i.tokenIsCurrency0 ?? false
  const tokenDecimals = i.tokenDecimals ?? 18
  const startTick = alignedStartTick(i.startTickToken0Frame, tokenIs0, spacing)
  const rawPrice = Math.exp((tokenIs0 ? startTick : -startTick) * LOG_TICK_BASE)
  const priceInQuote = rawPrice * 10 ** (tokenDecimals - (i.quoteDecimals ?? 18))
  const marketCapInQuote = priceInQuote * (Number(i.supply ?? LAUNCH_SUPPLY) / 10 ** tokenDecimals)
  return {
    startTick,
    priceInQuote,
    marketCapInQuote,
    marketCapUsd: i.quoteUsd === undefined ? undefined : marketCapInQuote * i.quoteUsd,
  }
}

/** Inverse of `openingMarketCap`: the token0-frame start tick (rounded to the nearest multiple of the spacing) that
 *  opens at `marketCapUsd`. This is the value the price updater registers per quote. */
export function startTickForMarketCap(i: {
  marketCapUsd: number
  quoteUsd: number
  supply?: bigint
  quoteDecimals?: number
  tickSpacing?: number
  tokenDecimals?: number
}): number {
  if (!(i.marketCapUsd > 0) || !(i.quoteUsd > 0)) throw new Error('market cap and quote price must be positive')
  const spacing = i.tickSpacing ?? TICK_SPACING
  const tokenDecimals = i.tokenDecimals ?? 18
  const supply = Number(i.supply ?? LAUNCH_SUPPLY) / 10 ** tokenDecimals
  const priceInQuote = i.marketCapUsd / i.quoteUsd / supply
  const rawPrice = priceInQuote * 10 ** ((i.quoteDecimals ?? 18) - tokenDecimals)
  const tick = Math.round(Math.log(rawPrice) / LOG_TICK_BASE / spacing) * spacing + 0
  // `LaunchFactoryCore._validateStartTickFrame` keeps one spacing of headroom from both extremes.
  if (tick < MIN_TICK + spacing || tick > MAX_TICK - spacing) throw new Error(`start tick ${tick} out of range`)
  return tick
}

// ---------------------------------------------------------------------------------------------------------------
// LaunchParams
// ---------------------------------------------------------------------------------------------------------------

/** The tax policy of the reference deployment (bounds 1-10% per side; protocol takes 10% of the tax, clamped to
 *  0.2%-1% of volume; anti-snipe 99% decaying over 20 s; dividends need >= 10,000 tokens). Read the live policy
 *  from `factory.taxPolicy()`; this is for previews before a chain is reachable and for tests. */
export const REFERENCE_TAX_POLICY: TaxPolicy = {
  taxFeeBounds: {
    minimumBuyTaxRate: 1_000_000,
    maximumBuyTaxRate: 10_000_000,
    minimumSellTaxRate: 1_000_000,
    maximumSellTaxRate: 10_000_000,
  },
  protocolFeeConfiguration: {
    protocolTaxShare: 10_000_000,
    minimumProtocolFeeRate: 200_000,
    maximumProtocolFeeRate: 1_000_000,
    protocolFeeRecipient: zeroAddress,
  },
  antiSnipeConfiguration: { startTotalFeeRate: 99_000_000, windowSeconds: 20 },
  minimumDividendHoldingRequirement: 10_000n * 10n ** 18n,
}

export interface BuildLaunchParamsInput {
  /** Wallet that sends the transaction (salt scope and default creator / fee recipient). */
  sender: Address
  name: string
  symbol: string
  contractURI?: string
  creatorSalt: Hex
  quoteToken?: Address
  /** `factory.configVersion()` read right before submitting. */
  configVersion: bigint | number
  /** Unix seconds; default now + 20 minutes. */
  deadline?: bigint | number
  tax: TaxConfiguration
  creator?: Address
  creatorFeeRecipient?: Address
  integratorFeeRecipient?: Address
  /** Empty (default) = the hook creates one 100% slot for (creatorFeeRecipient, creator). */
  feeSlots?: readonly FeeSlotInput[]
  metadataEditable?: boolean
  /** Extra on-chain key/value metadata, in order. */
  metadata?: Record<string, string> | readonly (readonly [string, string])[]
  antiSnipeEnabled?: boolean
}

/** The exact `LaunchParams` tuple for `createLaunch`, with the factory's cheap preconditions checked up front. */
export function buildLaunchParams(i: BuildLaunchParamsInput): LaunchParams {
  if (!i.name || !i.symbol) throw new Error('token name and symbol are required')
  const entries = i.metadata ? (Array.isArray(i.metadata) ? i.metadata : Object.entries(i.metadata)) : []
  if (entries.some(([k]) => !k)) throw new Error('metadata keys must be non-empty')
  const creator = i.creator ?? i.sender
  const creatorFeeRecipient = i.creatorFeeRecipient ?? creator
  const integratorFeeRecipient = i.integratorFeeRecipient ?? zeroAddress
  if (i.tax.integratorAllocationShare !== 0 && integratorFeeRecipient === zeroAddress)
    throw new Error('an integrator share needs an integrator fee recipient')
  const feeSlots = [...(i.feeSlots ?? [])]
  if (feeSlots.length > MAX_FEE_SLOTS) throw new Error(`at most ${MAX_FEE_SLOTS} fee slots`)
  if (feeSlots.length) {
    if (feeSlots.some((s) => s.relativeWeightBps === 0)) throw new Error('fee slot weights must be non-zero')
    if (feeSlots.reduce((a, s) => a + s.relativeWeightBps, 0) !== Number(BPS)) throw new Error('fee slot weights must sum to 10,000')
    const creatorSlots = feeSlots.filter((s) => s.isCreator)
    if (
      creatorSlots.length > 1 ||
      creatorSlots.some((s) => !isAddressEqual(s.recipient, creatorFeeRecipient) || !isAddressEqual(s.admin, creator))
    )
      throw new Error('the creator slot must be (creatorFeeRecipient, creator), at most one')
  }
  const deadline = i.deadline ?? Math.floor(Date.now() / 1000) + 20 * 60
  return {
    creator,
    feeSlots,
    tokenName: i.name,
    tokenSymbol: i.symbol,
    tokenContractURI: i.contractURI ?? '',
    creatorSalt: i.creatorSalt,
    quoteToken: i.quoteToken ?? NATIVE_QUOTE,
    expectedConfigVersion: BigInt(i.configVersion),
    deadline: BigInt(deadline),
    metadataEditable: i.metadataEditable ?? false,
    metadataKeys: entries.map(([k]) => k),
    metadataValues: entries.map(([, v]) => v),
    taxConfiguration: i.tax,
    creatorFeeRecipient,
    integratorFeeRecipient,
    antiSnipeEnabled: i.antiSnipeEnabled ?? false,
  }
}
