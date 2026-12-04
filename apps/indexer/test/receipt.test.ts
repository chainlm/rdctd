import assert from 'node:assert/strict'
import { test } from 'node:test'
import { encodeAbiParameters, encodeEventTopics, getAbiItem, pad, type Address, type Hex } from 'viem'
import { poolManagerAbi, shieldRouterAbi } from '@rdctd/sdk'
import { findInitialize, findSwap, traderOf, type ReceiptLog, findSwapNear } from '../src/receipt.ts'

const a = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address
const PM = a(0xaa)
const HOOK = a(0xbb)
const TOKEN = a(0xcc)
const ROUTER = a(0xdd)
const SHIELD = a(0xee)
const VAULT = a(0xff)
const ALICE = a(1)
const BOB = a(2)
const POOL: Hex = `0x${'11'.repeat(32)}`
const OTHER_POOL: Hex = `0x${'22'.repeat(32)}`
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const ZERO = a(0)

const swapItem = getAbiItem({ abi: poolManagerAbi, name: 'Swap' })
const initItem = getAbiItem({ abi: poolManagerAbi, name: 'Initialize' })
const shieldedItem = getAbiItem({ abi: shieldRouterAbi, name: 'Shielded' })
const dataOf = (item: { inputs: readonly { indexed?: boolean }[] }, values: unknown[]) =>
  encodeAbiParameters(item.inputs.filter((i) => !i.indexed) as never, values as never)

const swap = (logIndex: number, pool: Hex, sender: Address, amount0: bigint, amount1: bigint, address = PM): ReceiptLog => ({
  address,
  logIndex,
  topics: encodeEventTopics({ abi: [swapItem], args: { id: pool, sender } }) as Hex[],
  data: dataOf(swapItem, [amount0, amount1, 2n ** 96n, 5n, 7, 0]),
})
const transfer = (logIndex: number, token: Address, from: Address, to: Address): ReceiptLog => ({
  address: token,
  logIndex,
  topics: [TRANSFER, pad(from), pad(to)],
  data: pad('0x01'),
})
const shielded = (logIndex: number, token: Address, payer: Address, recipient: Address): ReceiptLog => ({
  address: SHIELD,
  logIndex,
  topics: encodeEventTopics({ abi: [shieldedItem], args: { token, payer, recipient } }) as Hex[],
  data: dataOf(shieldedItem, [a(0x77), 1n]),
})
const q = (isBuy: boolean, swapLogIndex: number, shieldRouter: Address = SHIELD) => ({
  token: TOKEN,
  poolManager: PM,
  poolId: POOL,
  isBuy,
  swapLogIndex,
  shieldRouter,
  ignore: [HOOK],
  fallback: a(0x99),
})

test('findInitialize: the pool of our id, from the PoolManager only', () => {
  const topics = encodeEventTopics({ abi: [initItem], args: { id: POOL, currency0: ZERO, currency1: TOKEN } }) as Hex[]
  const data = dataOf(initItem, [0, 200, HOOK, 2n ** 96n, -196400])
  const log: ReceiptLog = { address: PM, logIndex: 3, topics, data }
  assert.deepEqual(findInitialize([log], PM, POOL), { currency0: ZERO, currency1: TOKEN, tickSpacing: 200, hooks: HOOK, sqrtPriceX96: 2n ** 96n, tick: -196400 })
  assert.equal(findInitialize([log], PM, OTHER_POOL), null)
  assert.equal(findInitialize([{ ...log, address: a(0x66) }], PM, POOL), null) // a look-alike from another contract
  assert.equal(findInitialize([], PM, POOL), null)
})

test('findSwap: the last Swap of the pool before the hook log', () => {
  const logs = [swap(2, POOL, ROUTER, -5n, 9n), swap(4, OTHER_POOL, ROUTER, -1n, 1n), swap(6, POOL, ROUTER, 7n, -3n), swap(9, POOL, ROUTER, -8n, 8n)]
  assert.equal(findSwap(logs, PM, POOL, 3)?.logIndex, 2)
  const second = findSwap(logs, PM, POOL, 7)
  assert.deepEqual(second && [second.logIndex, second.amount0, second.amount1, second.sender, second.tick], [6, 7n, -3n, ROUTER, 7])
  assert.equal(findSwap(logs, PM, POOL, 2), null) // nothing before
  assert.equal(findSwap(logs, PM, OTHER_POOL, 100)?.logIndex, 4)
  assert.equal(findSwap([swap(1, POOL, ROUTER, 1n, 1n, a(0x66))], PM, POOL, 5), null) // not the PoolManager
})

test('traderOf a buy: whoever the PoolManager sends the token to', () => {
  const logs = [swap(1, POOL, ROUTER, -5n, 9n), transfer(2, TOKEN, PM, HOOK), transfer(3, a(0x55), PM, BOB), transfer(4, TOKEN, PM, ALICE)]
  assert.equal(traderOf(logs, q(true, 1)), ALICE) // the hook is ignored, another token's transfer is not ours
})

test('traderOf a sell: whoever pays the token into the PoolManager', () => {
  const logs = [transfer(0, TOKEN, BOB, PM), swap(1, POOL, ROUTER, 5n, -9n), transfer(2, TOKEN, PM, HOOK), transfer(3, TOKEN, ALICE, PM)]
  assert.equal(traderOf(logs, q(false, 1)), ALICE) // only transfers after the Swap count
})

test('traderOf a buy-and-wrap: the recipient the shield router names', () => {
  const logs = [swap(1, POOL, SHIELD, -5n, 9n), transfer(2, TOKEN, PM, SHIELD), transfer(3, TOKEN, SHIELD, VAULT), shielded(4, TOKEN, ALICE, BOB)]
  assert.equal(traderOf(logs, q(true, 1)), BOB)
  // without the router's log (it always follows) the router itself is reported, never a guess
  assert.equal(traderOf(logs.slice(0, 3), q(true, 1)), SHIELD)
  // a deployment without a shield router: a zero address is not a router
  assert.equal(traderOf([swap(1, POOL, ROUTER, -5n, 9n), transfer(2, TOKEN, PM, ZERO)], q(true, 1, ZERO)), ZERO)
})

test('traderOf: two trades of one pool in one transaction keep their own traders', () => {
  const logs = [swap(1, POOL, ROUTER, -5n, 9n), transfer(2, TOKEN, PM, ALICE), swap(3, POOL, ROUTER, 5n, -9n), transfer(4, TOKEN, BOB, PM)]
  assert.equal(traderOf(logs, q(true, 1)), ALICE)
  assert.equal(traderOf(logs, q(false, 3)), BOB)
  // the first trade does not look past the second Swap
  assert.equal(traderOf([logs[0]!, logs[2]!, logs[3]!], q(true, 1)), a(0x99))
})

test('traderOf: the fallback when the receipt does not say', () => {
  assert.equal(traderOf([swap(1, POOL, ROUTER, -5n, 9n)], q(true, 1)), a(0x99))
})

test('traderOf: a buy through a forwarder belongs to whoever the forwarder sends it to', () => {
  const ADAPTER = a(0x44)
  const logs = [swap(1, POOL, ADAPTER, -5n, 9n), transfer(2, TOKEN, PM, HOOK), transfer(3, TOKEN, PM, ADAPTER), transfer(4, TOKEN, ADAPTER, ALICE)]
  assert.equal(traderOf(logs, { ...q(true, 1), forwarders: [ADAPTER] }), ALICE)
  assert.equal(traderOf(logs, q(true, 1)), ADAPTER) // not told about the forwarder
  assert.equal(traderOf(logs.slice(0, 3), { ...q(true, 1), forwarders: [ADAPTER] }), ADAPTER) // it kept the tokens
})

test('findSwapNear: the Swap before the log, else the first one after it (Bankr\'s ledger logs from either side)', () => {
  const logs = [swap(2, OTHER_POOL, ROUTER, -1n, 1n), swap(5, POOL, ROUTER, -5n, 9n), swap(9, POOL, ROUTER, 7n, -3n)]
  assert.equal(findSwapNear(logs, PM, POOL, 6)?.logIndex, 5, 'the last one before')
  assert.equal(findSwapNear(logs, PM, POOL, 3)?.logIndex, 5, 'none before: the first after')
  assert.equal(findSwapNear(logs, PM, POOL, 1)?.amount0, -5n)
  assert.equal(findSwapNear([swap(2, OTHER_POOL, ROUTER, -1n, 1n)], PM, POOL, 1), null)
})
