import assert from 'node:assert/strict'
import { test } from 'node:test'
import { zeroAddress, type Address } from 'viem'
import { answerAt, type Round, type RoundReader } from '../src/ethusd.ts'
import { ethPerUnit, toEthWei, type PriceReader } from '../src/quotes.ts'

const PHASE = 7n << 64n
// rounds 1..100 of phase 7, updated every 1000 s from t=10_000, answer = 3000 USD + round
const rounds = new Map<bigint, Round>()
for (let i = 1n; i <= 100n; i++)
  rounds.set(PHASE + i, { roundId: PHASE + i, answer: (3000n + i) * 10n ** 8n, updatedAt: 10_000n + (i - 1n) * 1000n })
let reads = 0
const reader: RoundReader = {
  async latest() {
    return rounds.get(PHASE + 100n)!
  },
  async round(id) {
    reads++
    return rounds.get(id) ?? null
  },
}

test('the answer at a moment is the last round updated at or before it', async () => {
  assert.equal(await answerAt(reader, 10_000n), 3001n * 10n ** 8n)
  assert.equal(await answerAt(reader, 10_999n), 3001n * 10n ** 8n)
  assert.equal(await answerAt(reader, 11_000n), 3002n * 10n ** 8n)
  assert.equal(await answerAt(reader, 55_500n), 3046n * 10n ** 8n)
  // after the latest round, and before the phase's first
  assert.equal(await answerAt(reader, 10n ** 12n), 3100n * 10n ** 8n)
  assert.equal(await answerAt(reader, 5n), 3001n * 10n ** 8n)
})

test('the search reads a handful of rounds, not all of them', async () => {
  reads = 0
  await answerAt(reader, 73_250n)
  assert.ok(reads <= 11, String(reads))
  // a moment just before the latest round: one read
  reads = 0
  assert.equal(await answerAt(reader, 108_500n), 3099n * 10n ** 8n)
  assert.equal(reads, 1)
})

const USDC = '0x0491d01b7baa35acfd321ba73a2d4c713fae3865' as Address
const price = (ethUsd: bigint): PriceReader => ({
  weth: zeroAddress,
  stateView: zeroAddress,
  launch: async () => null,
  decimals: async (a) => (a === USDC ? 6 : 18),
  sqrtPriceX96: async () => 0n,
  ethUsd: async () => ethUsd,
})

test('a dollar stablecoin is priced at ETH/USD: 4,000 USDC at $2,000 is 2 ETH', async () => {
  const r = price(2000n * 10n ** 8n)
  assert.equal(await ethPerUnit(91342, r, USDC), 5n * 10n ** 14n)
  assert.equal(await toEthWei(91342, r, USDC, 4000n * 10n ** 6n), 2n * 10n ** 18n)
})

test('without an ETH/USD answer a dollar stablecoin reads 0', async () => {
  assert.equal(await ethPerUnit(91342, price(0n), USDC), 0n)
})
