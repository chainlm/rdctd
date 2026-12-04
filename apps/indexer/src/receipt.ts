// What the indexer reads out of a transaction's receipt.
//
// The PoolManager is the chain's shared one: its Initialize and Swap logs are every v4 pool's, not ours, and neither
// can be filtered by hook (the hook is not an indexed argument). So the indexer does not subscribe to the PoolManager
// at all. It follows the hook's own logs, which only our pools produce, and reads the PoolManager log that belongs to
// each one out of the same transaction's receipt:
//   - hook PoolRegistered  ->  the pool's Initialize (currencies, tick spacing, opening price)
//   - hook Trade           ->  the Swap right before it (amounts, price after)
// The hook's Trade does not say who traded (its `executor` is the router). That comes from the token's own Transfer
// in the same receipt: a buy's tokens leave the PoolManager for the buyer, a sell's tokens reach it from the seller.
// Pure functions over the receipt's logs, so they are tested without a chain.
import { decodeEventLog, getAbiItem, toEventSelector, type Address, type Hex } from 'viem'
import { poolManagerAbi, shieldRouterAbi } from '@rdctd/sdk'

export interface ReceiptLog {
  address: Address
  topics: readonly Hex[] | Hex[]
  data: Hex
  logIndex: number
}

const initializeEvent = getAbiItem({ abi: poolManagerAbi, name: 'Initialize' })
const swapEvent = getAbiItem({ abi: poolManagerAbi, name: 'Swap' })
const shieldedEvent = getAbiItem({ abi: shieldRouterAbi, name: 'Shielded' })
const INITIALIZE = toEventSelector(initializeEvent)
const SWAP = toEventSelector(swapEvent)
const SHIELDED = toEventSelector(shieldedEvent)
/** ERC-20 `Transfer(address indexed from, address indexed to, uint256 value)`. */
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const topicAddress = (topic: Hex) => `0x${topic.slice(26)}`.toLowerCase() as Address

export interface InitializedPool {
  currency0: Address
  currency1: Address
  tickSpacing: number
  hooks: Address
  sqrtPriceX96: bigint
  tick: number
}

/** The PoolManager's Initialize of `poolId` in this receipt, or null. */
export function findInitialize(logs: readonly ReceiptLog[], poolManager: Address, poolId: Hex): InitializedPool | null {
  for (const log of logs) {
    if (!same(log.address, poolManager) || log.topics[0] !== INITIALIZE || !same(log.topics[1] ?? '', poolId)) continue
    const { args } = decodeEventLog({ abi: [initializeEvent], data: log.data, topics: log.topics as [Hex, ...Hex[]] })
    return {
      currency0: args.currency0.toLowerCase() as Address,
      currency1: args.currency1.toLowerCase() as Address,
      tickSpacing: Number(args.tickSpacing),
      hooks: args.hooks.toLowerCase() as Address,
      sqrtPriceX96: args.sqrtPriceX96,
      tick: Number(args.tick),
    }
  }
  return null
}

export interface PoolSwap {
  logIndex: number
  /** The contract that called the PoolManager (a router). */
  sender: Address
  /** The swapper's deltas: negative = paid into the pool. */
  amount0: bigint
  amount1: bigint
  sqrtPriceX96: bigint
  tick: number
}

/** The PoolManager's Swap of `poolId` that the hook log at `beforeLogIndex` belongs to: the last one before it. */
export function findSwap(logs: readonly ReceiptLog[], poolManager: Address, poolId: Hex, beforeLogIndex: number): PoolSwap | null {
  let hit: ReceiptLog | null = null
  for (const log of logs) {
    if (log.logIndex >= beforeLogIndex) continue
    if (!same(log.address, poolManager) || log.topics[0] !== SWAP || !same(log.topics[1] ?? '', poolId)) continue
    if (!hit || log.logIndex > hit.logIndex) hit = log
  }
  if (!hit) return null
  const { args } = decodeEventLog({ abi: [swapEvent], data: hit.data, topics: hit.topics as [Hex, ...Hex[]] })
  return {
    logIndex: hit.logIndex,
    sender: args.sender.toLowerCase() as Address,
    amount0: args.amount0,
    amount1: args.amount1,
    sqrtPriceX96: args.sqrtPriceX96,
    tick: Number(args.tick),
  }
}

export interface TraderQuery {
  token: Address
  poolManager: Address
  poolId: Hex
  isBuy: boolean
  /** logIndex of this trade's Swap. */
  swapLogIndex: number
  /** The shield router (0x0 when the deployment has none): a buy it receives belongs to whoever it wrapped for. */
  shieldRouter: Address
  /** Contracts that buy for someone and pass the tokens on in the same transaction (the launch buy adapter, for a
   *  launch's first buy): a buy they receive belongs to whoever they send it to. */
  forwarders?: readonly Address[]
  /** Protocol contracts and sinks: a token transfer to one of them is never the buyer's. */
  ignore: readonly Address[]
  /** Used when the receipt does not say (it always should). */
  fallback: Address
}

/**
 * Who traded. A buy: the first transfer of the token out of the PoolManager after the Swap goes to the buyer (to the
 * shield router for a buy-and-wrap, and then the router's own Shielded log names whose encrypted balance received
 * it; to a forwarder for a launch's first buy, and then the forwarder's own transfer names the buyer). A sell: the first transfer of the token into the PoolManager after the Swap comes from the seller. Only logs
 * up to the pool's next Swap are looked at, so two trades of one pool in one transaction keep their own traders.
 */
export function traderOf(logs: readonly ReceiptLog[], q: TraderQuery): Address {
  let end = Infinity
  for (const log of logs) {
    if (log.logIndex <= q.swapLogIndex || log.logIndex >= end) continue
    if (same(log.address, q.poolManager) && log.topics[0] === SWAP && same(log.topics[1] ?? '', q.poolId)) end = log.logIndex
  }
  const window = logs.filter((l) => l.logIndex > q.swapLogIndex && l.logIndex < end).sort((a, b) => a.logIndex - b.logIndex)
  const pm = q.poolManager.toLowerCase()
  for (const log of window) {
    if (!same(log.address, q.token) || log.topics[0] !== TRANSFER || log.topics.length < 3) continue
    const from = topicAddress(log.topics[1]!)
    const to = topicAddress(log.topics[2]!)
    if (q.isBuy) {
      if (from !== pm || q.ignore.some((a) => same(a, to))) continue
      if (q.forwarders?.some((f) => same(f, to))) {
        for (const next of window) {
          if (next.logIndex <= log.logIndex || !same(next.address, q.token) || next.topics[0] !== TRANSFER || next.topics.length < 3) continue
          if (topicAddress(next.topics[1]!) === to) return topicAddress(next.topics[2]!)
        }
        return to
      }
      if (!same(to, q.shieldRouter) || BigInt(q.shieldRouter) === 0n) return to
      for (const s of window) {
        if (s.logIndex < log.logIndex || !same(s.address, q.shieldRouter) || s.topics[0] !== SHIELDED) continue
        const { args } = decodeEventLog({ abi: [shieldedEvent], data: s.data, topics: s.topics as [Hex, ...Hex[]] })
        if (same(args.token, q.token)) return args.recipient.toLowerCase() as Address
      }
      return to
    }
    if (to === pm) return from
  }
  return q.fallback.toLowerCase() as Address
}

/** The Swap of `poolId` that a log at `logIndex` belongs to when the log may come from either side of it (Bankr's fee
 *  ledger records a swap's fee from the hook, before or after the PoolManager's Swap): the last Swap before the log,
 *  else the first one after it. */
export function findSwapNear(logs: readonly ReceiptLog[], poolManager: Address, poolId: Hex, logIndex: number): PoolSwap | null {
  const before = findSwap(logs, poolManager, poolId, logIndex)
  if (before) return before
  let after: ReceiptLog | null = null
  for (const log of logs) {
    if (log.logIndex <= logIndex) continue
    if (!same(log.address, poolManager) || log.topics[0] !== SWAP || !same(log.topics[1] ?? '', poolId)) continue
    if (!after || log.logIndex < after.logIndex) after = log
  }
  return after ? findSwap(logs, poolManager, poolId, after.logIndex + 1) : null
}
