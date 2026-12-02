// Price sources as runtime configuration: QUOTE_PRICES parsing (strict, never throwing), its merge over the in-code
// defaults, and the pricing that results.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { zeroAddress, type Address, type Hex } from 'viem'

const USDC = '0x036cbd53842c5426634e7929541ec2318f3dcf7e' as Address
const NEW = '0xabcdefabcdefabcdefabcdefabcdefabcdef0001' as Address
const OTHER = '0x2222222222222222222222222222222222222222' as Address
const POOL = `0x${'ab'.repeat(32)}` as Hex

// the module reads QUOTE_PRICES once, when it loads: set it first, then import
process.env.QUOTE_PRICES = JSON.stringify({
  [`0x${NEW.slice(2).toUpperCase()}`]: { kind: 'fixed', ethPerUnitWei: '250000000000000' },
  [USDC]: { kind: 'none' },
  '0xnot-an-address': { kind: 'usd' },
})
const warnings: string[] = []
const warn = console.warn
console.warn = (m: string) => void warnings.push(String(m))
const q = await import('../src/quotes.ts')
console.warn = warn

const reader = (ethUsd = 2000n * 10n ** 8n): import('../src/quotes.ts').PriceReader => ({
  weth: '0x4200000000000000000000000000000000000006',
  stateView: zeroAddress,
  launch: async () => null,
  decimals: async (a) => (a.toLowerCase() === USDC ? 6 : 18),
  sqrtPriceX96: async () => 0n,
  ethUsd: async () => ethUsd,
})

const parse = (v: unknown) => {
  const w: string[] = []
  const out = q.parseQuotePrices(typeof v === 'string' ? v : JSON.stringify(v), (m) => void w.push(m))
  return { out, w }
}

test('unset or blank: no entries, no warnings', () => {
  for (const v of [undefined, '', '   ']) {
    const w: string[] = []
    assert.deepEqual(q.parseQuotePrices(v, (m) => void w.push(m)), {})
    assert.deepEqual(w, [])
  }
})

test('bad JSON or a non-object is logged and ignored as a whole, never thrown', () => {
  for (const v of ['{', 'null', '[]', '"usd"', '42']) {
    const { out, w } = parse(v)
    assert.deepEqual(out, {}, v)
    assert.equal(w.length, 1, v)
  }
})

test('every kind parses, keys are lowercased', () => {
  const { out, w } = parse({
    '0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA': { kind: 'usd' },
    '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb': { kind: 'eth' },
    '0xcccccccccccccccccccccccccccccccccccccccc': { kind: 'fixed', ethPerUnitWei: '123' },
    '0xdddddddddddddddddddddddddddddddddddddddd': { kind: 'v4pool', poolId: POOL, other: zeroAddress },
    '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee': { kind: 'v4pool', poolId: POOL, other: OTHER, stateView: OTHER },
    '0xffffffffffffffffffffffffffffffffffffffff': { kind: 'none' },
  })
  assert.deepEqual(w, [])
  assert.deepEqual(out, {
    '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa': { kind: 'usd' },
    '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb': { kind: 'eth' },
    '0xcccccccccccccccccccccccccccccccccccccccc': { kind: 'fixed', ethPerUnitWei: 123n },
    '0xdddddddddddddddddddddddddddddddddddddddd': { kind: 'v4pool', poolId: POOL, other: zeroAddress },
    '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee': { kind: 'v4pool', poolId: POOL, other: OTHER, stateView: OTHER },
    '0xffffffffffffffffffffffffffffffffffffffff': { kind: 'none' },
  })
})

test('a bad entry is dropped alone, with a reason; the good ones stay', () => {
  const bad: Record<string, unknown> = {
    [zeroAddress]: { kind: 'usd' }, // ETH is fixed
    '0x12': { kind: 'usd' }, // not an address
    '0x3333333333333333333333333333333333333333': { kind: 'gold' },
    '0x4444444444444444444444444444444444444444': { kind: 'usd', extra: 1 },
    '0x5555555555555555555555555555555555555555': { kind: 'fixed', ethPerUnitWei: 1e15 }, // a number, not a string
    '0x6666666666666666666666666666666666666666': { kind: 'fixed', ethPerUnitWei: '0' },
    '0x7777777777777777777777777777777777777777': { kind: 'fixed', ethPerUnitWei: '-5' },
    '0x8888888888888888888888888888888888888888': { kind: 'v4pool', poolId: '0x12', other: OTHER },
    '0x9999999999999999999999999999999999999999': { kind: 'v4pool', poolId: POOL, other: 'eth' },
    [OTHER]: { kind: 'v4pool', poolId: POOL, other: OTHER }, // priced against itself
    '0xabababababababababababababababababababab': 'usd',
    '0xcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd': null,
    [NEW]: { kind: 'usd' },
  }
  const { out, w } = parse(bad)
  assert.deepEqual(out, { [NEW]: { kind: 'usd' } })
  assert.equal(w.length, Object.keys(bad).length - 1)
  for (const m of w) assert.match(m, /^QUOTE_PRICES entry .* ignored: /)
})

test('the same address twice (different case) keeps the first', () => {
  const upper = `0x${NEW.slice(2).toUpperCase()}`
  const { out, w } = parse(`{"${NEW}":{"kind":"usd"},"${upper}":{"kind":"eth"}}`)
  assert.deepEqual(out, { [NEW]: { kind: 'usd' } })
  assert.equal(w.length, 1)
})

test('merge: the environment wins, adds new assets, and "none" removes a default', () => {
  assert.deepEqual(q.mergeQuotePrices(84532, {}), { [USDC]: { kind: 'usd' } })
  assert.deepEqual(q.mergeQuotePrices(84532, { [USDC]: { kind: 'fixed', ethPerUnitWei: 7n } }), {
    [USDC]: { kind: 'fixed', ethPerUnitWei: 7n },
  })
  assert.deepEqual(q.mergeQuotePrices(84532, { [USDC]: { kind: 'none' }, [NEW]: { kind: 'eth' } }), { [NEW]: { kind: 'eth' } })
  // another chain has no defaults
  assert.deepEqual(q.mergeQuotePrices(1, { [NEW]: { kind: 'usd' } }), { [NEW]: { kind: 'usd' } })
})

test('at load: QUOTE_PRICES applies (mixed-case key), a bad key is warned about, nothing throws', async () => {
  assert.equal(warnings.length, 1)
  assert.match(warnings[0]!, /0xnot-an-address/)
  const r = reader()
  // the env entry prices NEW at 0.00025 ETH; the testnet USDC default was switched off by "none"
  assert.equal(await q.ethPerUnit(84532, r, NEW), 25n * 10n ** 13n)
  assert.equal(await q.toEthWei(84532, r, NEW, 4n * 10n ** 18n), 10n ** 15n)
  assert.equal(await q.ethPerUnit(84532, r, USDC), 0n)
  assert.equal(await q.priceKindOf(84532, r, NEW), 'fixed')
  assert.equal(await q.priceKindOf(84532, r, USDC), 'none')
  assert.equal(await q.priceKindOf(84532, r, zeroAddress), 'eth')
  assert.equal(await q.priceKindOf(84532, r, r.weth), 'eth')
})

test('priceKindOf: one of our launches without an entry is "launch"', async () => {
  const r = { ...reader(), launch: async (t: Address) => (t === OTHER ? { priceWei: 10n ** 15n, quote: zeroAddress } : null) }
  assert.equal(await q.priceKindOf(84532, r, OTHER), 'launch')
  assert.equal(await q.ethPerUnit(84532, r, OTHER), 10n ** 15n)
})
