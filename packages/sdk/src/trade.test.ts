import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decodeFunctionData, encodeFunctionData, zeroAddress, type Address } from 'viem'
import { buyCall, isBankr, paysInEth, poolKeyOf, quoteCall, sellCall } from './trade.ts'
import { BANKR_HOOK } from './bankr.ts'
import { swapRouterAbi } from './generated/abis.ts'

const a = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address
const WETH = '0x4200000000000000000000000000000000000006' as Address
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' as Address
// a coin that sorts before WETH (bunnyIP on Base) and one that sorts after it
const LOW = '0x2fABDb1EC4366635Ea446aB615428A1A868Ce35D' as Address
const HIGH = '0xc08F202600F9e065051b393F787cB77A29edDC7D' as Address
const bankr = { hook: BANKR_HOOK, swapRouter: a(1), quoter: a(2), weth: WETH }
const own = { hook: a(3), swapRouter: a(1), quoter: a(2), weth: zeroAddress }

test('which pools: Bankr by its hook, ours otherwise', () => {
  assert.equal(isBankr(bankr), true)
  assert.equal(isBankr(own), false)
  assert.deepEqual(poolKeyOf(bankr, LOW, WETH), { currency0: LOW, currency1: WETH, fee: 0x800000, tickSpacing: 200, hooks: BANKR_HOOK })
  assert.deepEqual(poolKeyOf(own, HIGH, zeroAddress), { currency0: zeroAddress, currency1: HIGH, fee: 0, tickSpacing: 200, hooks: a(3) })
})

test('ETH pays native and WETH pools, not other ERC-20s', () => {
  assert.equal(paysInEth(bankr, WETH), true)
  assert.equal(paysInEth(bankr, USDC), false)
  assert.equal(paysInEth(own, zeroAddress), true)
  assert.equal(paysInEth(own, WETH), false, 'a chain without a WETH set')
})

test('quote: the direction follows the address order, hook data empty', () => {
  for (const [coin, wethIs0] of [[LOW, false], [HIGH, true]] as const) {
    const buy = quoteCall(bankr, { token: coin, quote: WETH, amountIn: 5n, isBuy: true }).args[0]
    const sell = quoteCall(bankr, { token: coin, quote: WETH, amountIn: 5n, isBuy: false }).args[0]
    assert.equal(buy.zeroForOne, wethIs0, 'a buy spends the quote')
    assert.equal(sell.zeroForOne, !wethIs0)
    assert.equal(buy.hookData, '0x')
  }
})

test('buy: WETH pools take ETH as value; USDC is pulled', () => {
  const o = { token: LOW, amountIn: 7n, amountOutMinimum: 1n, recipient: a(9), deadline: 1 }
  const eth = buyCall(bankr, { ...o, quote: WETH })
  assert.equal(eth.functionName, 'swapExactInputSingle')
  assert.equal(eth.value, 7n)
  assert.equal(buyCall(bankr, { ...o, quote: USDC }).value, 0n)
  assert.equal(decodeFunctionData({ abi: swapRouterAbi, data: encodeFunctionData(eth) }).functionName, 'swapExactInputSingle')
})

test('sell: a WETH pool pays out ETH (sellForEth); native and USDC pools sell as usual', () => {
  const o = { token: LOW, amountIn: 7n, amountOutMinimum: 1n, recipient: a(9), deadline: 1 }
  const weth = sellCall(bankr, { ...o, quote: WETH })
  assert.equal(weth.functionName, 'sellForEth')
  assert.equal(weth.value, 0n)
  assert.equal(weth.args[0].zeroForOne, true, 'the coin is currency0: selling it is zero for one')
  encodeFunctionData(weth)
  assert.equal(sellCall(bankr, { ...o, quote: USDC }).functionName, 'swapExactInputSingle')
  assert.equal(sellCall(own, { ...o, token: HIGH, quote: zeroAddress }).functionName, 'swapExactInputSingle')
})
