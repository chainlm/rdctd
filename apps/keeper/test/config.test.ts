import assert from 'node:assert/strict'
import { test } from 'node:test'
import { describeConfig, loadConfig } from '../src/config.ts'

// a throwaway value of the right shape; never a real key
const KEY = `0x${'11'.repeat(32)}`

test('defaults: dry run on, every registered quote, two L1 RPCs, no key means idle', () => {
  const c = loadConfig({})
  assert.equal(c.dryRun, true)
  assert.equal(c.quotes, 'all')
  assert.deepEqual(c.skipQuotes, [])
  assert.deepEqual(c.overrides, {})
  assert.equal(c.indexerUrl, undefined)
  assert.equal(c.intervalS, 300)
  assert.equal(c.priceRpcUrls.length, 2)
  assert.equal(c.privateKey, undefined)
  assert.equal(c.maxFeeWei, 10n ** 9n)
  assert.equal(c.network.chain.id, 84532)
  assert.equal(loadConfig({ LAUNCHPAD_NETWORK: 'base' }).network.chain.id, 8453)
})

test('dry run is only off on an explicit 0/false/no/off', () => {
  for (const v of ['0', 'false', 'no', 'off', 'OFF'])
    assert.equal(loadConfig({ KEEPER_DRY_RUN: v }).dryRun, false)
  for (const v of ['1', 'true', 'yes', 'flase', ' '])
    assert.equal(loadConfig({ KEEPER_DRY_RUN: v }).dryRun, true)
})

test('invalid settings fail at start', () => {
  assert.throws(() => loadConfig({ KEEPER_PRIVATE_KEY: '0x1234' }), /32-byte/)
  assert.throws(() => loadConfig({ PRICE_RPC_URLS: 'https://one.example' }), /at least two/)
  assert.throws(() => loadConfig({ KEEPER_QUOTES: 'ETH,USDC' }), /not ETH, WETH or an address/)
  assert.throws(() => loadConfig({ KEEPER_SKIP_QUOTES: '0x12' }), /not ETH, WETH or an address/)
  assert.throws(() => loadConfig({ INDEXER_URL: 'indexer:42069' }), /http/)
  assert.throws(() => loadConfig({ KEEPER_MAX_PRICE_JUMP_BPS: '50' }), />= 100/)
  assert.throws(() => loadConfig({ KEEPER_DEVIATION_BPS: '100' }), /150/)
  assert.throws(() => loadConfig({ KEEPER_ETH_USD_MIN: '5000', KEEPER_ETH_USD_MAX: '4000' }), /below/)
  assert.throws(() => loadConfig({ ALERT_WEBHOOK_URL: 'http://hooks.example/x' }), /https/)
  assert.throws(() => loadConfig({ LAUNCHPAD_NETWORK: 'giwa' }), /unknown network/)
  assert.equal(loadConfig({ KEEPER_MAX_FEE_GWEI: '0.05' }).maxFeeWei, 5n * 10n ** 7n)
})

test('describeConfig carries no key and no full URL', () => {
  const c = loadConfig({
    KEEPER_PRIVATE_KEY: KEY,
    RPC_URL: 'https://base.example/v2/rpc-secret',
    PRICE_RPC_URLS: 'https://l1.example/key-one,https://l1b.example/?apikey=two',
    ALERT_WEBHOOK_URL: 'https://hooks.example/services/T0/B0/hook-secret',
  })
  const text = JSON.stringify(describeConfig(c), (_, v) => (typeof v === 'bigint' ? String(v) : v))
  for (const secret of ['1111', 'rpc-secret', 'key-one', 'apikey', 'hook-secret'])
    assert.ok(!text.includes(secret), secret)
  assert.match(text, /base\.example/)
  assert.match(text, /"signerConfigured":true/)
})

const A = '0xAbCdEfabcdefabcdefabcdefabcdefabcdef0001'
test('quote lists: ETH, WETH and addresses (lowercased, deduplicated); an empty value is the default', () => {
  const c = loadConfig({ KEEPER_QUOTES: `eth, WETH,${A},${A.toLowerCase()}`, KEEPER_SKIP_QUOTES: A })
  assert.deepEqual(c.quotes, ['ETH', 'WETH', A.toLowerCase()])
  assert.deepEqual(c.skipQuotes, [A.toLowerCase()])
  // compose passes unset variables as empty strings
  const e = loadConfig({ KEEPER_QUOTES: '', KEEPER_SKIP_QUOTES: '', KEEPER_QUOTE_OVERRIDES: '', INDEXER_URL: '' })
  assert.equal(e.quotes, 'all')
  assert.deepEqual(e.skipQuotes, [])
  assert.equal(loadConfig({ INDEXER_URL: 'http://indexer:42069/' }).indexerUrl, 'http://indexer:42069')
})

test('KEEPER_QUOTE_OVERRIDES: strict, keyed by lowercase address', () => {
  const c = loadConfig({
    KEEPER_QUOTE_OVERRIDES: JSON.stringify({ [A]: { targetMcapUsd: 4800, maxStepSpacings: 25 }, '0x0491d01b7baa35acfd321ba73a2d4c713fae3865': { fixedUsd: 1 } }),
  })
  assert.deepEqual(c.overrides, {
    [A.toLowerCase()]: { targetMcapUsd: 4800, maxStepSpacings: 25 },
    '0x0491d01b7baa35acfd321ba73a2d4c713fae3865': { fixedUsd: 1 },
  })
  const bad = (v: unknown, re: RegExp) =>
    assert.throws(() => loadConfig({ KEEPER_QUOTE_OVERRIDES: typeof v === 'string' ? v : JSON.stringify(v) }), re)
  bad('{', /JSON/)
  bad([], /object/)
  bad({ GENESIS: { targetMcapUsd: 1 } }, /address/)
  bad({ [A]: { targetMcapUsd: 0 } }, /positive/)
  bad({ [A]: { targetMcapUsd: '4800' } }, /positive/)
  bad({ [A]: { fixedUsd: -1 } }, /positive/)
  bad({ [A]: { maxStepSpacings: 1.5 } }, /integer/)
  bad({ [A]: { skip: true } }, /unknown field/)
  bad({ [A]: 5 }, /object/)
  bad(`{"${A}":{},"${A.toLowerCase()}":{}}`, /twice/)
})
