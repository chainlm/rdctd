import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decodeFunctionData, encodeFunctionData, erc20Abi, getAbiItem, toFunctionSelector, zeroAddress, type Address, type Hex } from 'viem'
import {
  approveCall,
  buyAndShieldCall,
  confidentialTokenAbi,
  ensureWrapperCall,
  hasShield,
  revealAndSellCalls,
  shieldCall,
  unwrapCall,
  wrapperFactoryAbi,
  type UnwrapProof,
} from './shield.ts'
import { bankrPoolKey } from './bankr.ts'
import { poolIdOf } from './pool.ts'
import { shieldRouterAbi, swapRouterAbi } from './generated/abis.ts'


const a = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address
const HOOK = '0x2222222222222222222222222222222222222acc' as Address
const TOKEN = '0x3935ad6B15d2625C6a8649821E28fC0694f2DC7D' as Address
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' as Address
const d = { shieldRouter: a(1), incoWrapperFactory: a(2), hook: HOOK, swapRouter: a(3) }
const ZERO32: Hex = `0x${'00'.repeat(32)}`
const proof: UnwrapProof = {
  periodCounter: 2n,
  transferCounter: 5n,
  attestation: { handle: `0x${'aa'.repeat(32)}`, value: `0x${'00'.repeat(31)}01` as Hex },
  signatures: ['0x1234'],
}

test('the hand-written wrapper ABIs have the selectors of the deployed contracts', () => {
  // the signatures the live factory and the cUSDC wrapper on Base answer to (getWrapper and the read side were called)
  const sel = (abi: readonly unknown[], name: string) => toFunctionSelector(getAbiItem({ abi, name } as never) as never)
  assert.equal(sel(wrapperFactoryAbi, 'getWrapper'), '0xe41c0a8d')
  assert.equal(sel(wrapperFactoryAbi, 'createWrapper'), '0xa7c4f0ef')
  assert.equal(sel(confidentialTokenAbi, 'wrap'), '0xbf376c7a')
  assert.equal(sel(confidentialTokenAbi, 'unwrap'), toFunctionSelector('unwrap(address,uint256,uint256,uint256,(bytes32,bytes32),bytes[])'))
})

test('hasShield: both the router and the wrapper factory', () => {
  assert.equal(hasShield(d), true)
  assert.equal(hasShield({ ...d, shieldRouter: zeroAddress }), false)
  assert.equal(hasShield({ ...d, incoWrapperFactory: zeroAddress }), false)
})

test('buyAndShield: ETH input is sent as value, the pool key is the launch pool', () => {
  const c = buyAndShieldCall(d, { token: TOKEN, amountIn: 10n ** 17n, amountOutMinimum: 7n, recipient: a(9), deadline: 1_900_000_000 })
  assert.equal(c.address, d.shieldRouter)
  assert.equal(c.value, 10n ** 17n)
  const [p] = c.args
  assert.deepEqual(p.poolKey, { currency0: zeroAddress, currency1: TOKEN, fee: 0, tickSpacing: 200, hooks: HOOK })
  assert.equal(p.deadline, 1_900_000_000n)
  // our own hook: its comment layout, word 1 the comment
  assert.equal(p.hookData, `0x${'00'.repeat(32)}${ZERO32.slice(2)}`)
  const data = encodeFunctionData(c)
  assert.equal(decodeFunctionData({ abi: shieldRouterAbi, data }).functionName, 'buyAndShield')
})

test('buyAndShield: an ERC-20 quote sends no value and sorts the pool by address', () => {
  const c = buyAndShieldCall(d, { token: TOKEN, quote: USDC, amountIn: 5_000_000n, amountOutMinimum: 1n, recipient: a(9), deadline: 1n, comment: `0x${'ab'.repeat(32)}` })
  assert.equal(c.value, 0n)
  assert.deepEqual(c.args[0].poolKey, { currency0: TOKEN, currency1: USDC, fee: 0, tickSpacing: 200, hooks: HOOK })
  assert.equal(c.args[0].hookData, `0x${'00'.repeat(32)}${'ab'.repeat(32)}`)
})

test('buyAndShield on Bankr: its pool, empty hook data, WETH paid in ETH unless told otherwise', () => {
  const WETH = '0x4200000000000000000000000000000000000006' as Address
  const coin = '0x2fABDb1EC4366635Ea446aB615428A1A868Ce35D' as Address
  const key = bankrPoolKey(coin)
  // the pool of bunnyIP on Base, by the id in Bankr's launch index (the fork test checks the same key on chain)
  assert.deepEqual(key, { currency0: coin, currency1: WETH, fee: 0x800000, tickSpacing: 200, hooks: '0xf8Df392d399aF9c1235B02e5df8c56fEdb7978Cc' })
  assert.equal(poolIdOf(key), '0x70fb69c0fa226eac3c39d9bdb38eee25258feb3d474ff53cd14b0ff1668b4e82')
  const eth = buyAndShieldCall(d, { token: coin, quote: WETH, poolKey: key, amountIn: 5n, amountOutMinimum: 1n, recipient: a(9), deadline: 1n })
  assert.equal(eth.value, 5n)
  assert.equal(eth.args[0].hookData, '0x')
  const weth = buyAndShieldCall(d, { token: coin, quote: WETH, poolKey: key, amountIn: 5n, amountOutMinimum: 1n, recipient: a(9), deadline: 1n, payWithEth: false })
  assert.equal(weth.value, 0n)
  encodeFunctionData(eth)
})

test('shield, ensureWrapper, approve and unwrap encode', () => {
  assert.deepEqual(shieldCall(d, { token: TOKEN, amount: 3n, recipient: a(9) }).args, [TOKEN, 3n, a(9)])
  encodeFunctionData(shieldCall(d, { token: TOKEN, amount: 3n, recipient: a(9) }))
  encodeFunctionData(ensureWrapperCall(d, TOKEN))
  assert.equal(approveCall(TOKEN, a(3), 3n).address, TOKEN)
  const u = unwrapCall(a(7), { to: a(9), amount: 3n, proof })
  const decoded = decodeFunctionData({ abi: confidentialTokenAbi, data: encodeFunctionData(u) })
  assert.deepEqual(decoded.args, [a(9), 3n, 2n, 5n, proof.attestation, ['0x1234']])
})

test('reveal and sell: unwrap to the seller, approve the swap router, sell token for quote', () => {
  const calls = revealAndSellCalls(d, { token: TOKEN, wrapper: a(7), amount: 3n, amountOutMinimum: 1n, account: a(9), deadline: 5, proof })
  assert.deepEqual(calls.map((c) => [c.address, c.functionName]), [[a(7), 'unwrap'], [TOKEN, 'approve'], [a(3), 'swapExactInputSingle']])
  assert.equal(calls[0].args[0], a(9))
  assert.deepEqual(decodeFunctionData({ abi: erc20Abi, data: encodeFunctionData(calls[1]) }).args, [a(3), 3n])
  const sell = calls[2].args[0]
  // ETH is currency0, so selling the token is one-for-zero
  assert.equal(sell.zeroForOne, false)
  assert.equal(sell.recipient, a(9))
  assert.equal(decodeFunctionData({ abi: swapRouterAbi, data: encodeFunctionData(calls[2]) }).functionName, 'swapExactInputSingle')
  // against a quote that sorts after the token, selling is zero-for-one
  const usdc = revealAndSellCalls(d, { token: TOKEN, wrapper: a(7), quote: USDC, amount: 3n, amountOutMinimum: 1n, account: a(9), recipient: a(8), deadline: 5, proof })
  assert.equal(usdc[2].args[0].zeroForOne, true)
  assert.equal(usdc[2].args[0].recipient, a(8))
})
