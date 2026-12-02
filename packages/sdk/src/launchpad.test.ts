import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, readFileSync } from 'node:fs'
import { encodeAbiParameters, encodeFunctionData, keccak256, zeroAddress, type Address, type Hex } from 'viem'
import {
  base,
  basePreconf,
  baseSepolia,
  baseSepoliaPreconf,
  resolveLaunchpadNetwork,
  buildLaunchParams,
  launchTokenGenesis,
  launchTokenInitCodeHash,
  predictLaunchToken,
  scopedLaunchSalt,
  mineCreatorSalt,
  mineCreatorSaltAsync,
  launchPoolId,
  launchPoolKey,
  launchPoolPrice,
  quoteIsCurrency0,
  openingMarketCap,
  startTickForMarketCap,
  alignedStartTick,
  REFERENCE_TAX_POLICY as P,
} from './launchpad.ts'
import {
  previewTax,
  protocolRateNumerator,
  previewSwapFee,
  splitQuoteFee,
  splitCreatorFee,
  antiSnipeSurcharge,
  exactOutputRestricted,
  sideRates,
  FeeMathError,
} from './fees.ts'
import { pct, PERCENTAGE_SCALE, RATE_SCALE, TOKEN_ADDRESS_SUFFIX } from './constants.ts'
import { launchFactoryAbi } from './generated/abis.ts'
import { getLaunchpadDeployment, launchpadDeploymentMissingKeys } from './deployments.ts'
import type { TaxConfiguration } from './types.ts'

// ---- network resolution ----

test('the network defaults to Base Sepolia', () => {
  for (const env of [undefined, {}, { network: '' }, { network: 'base-sepolia' }]) {
    const r = resolveLaunchpadNetwork(env)
    assert.equal(r.network, 'base-sepolia')
    assert.equal(r.isTestnet, true)
    assert.equal(r.chain, baseSepolia)
    // the testnet's public Flashblocks endpoint is not open: without one of the caller's own, the plain chain
    assert.equal(r.preconfChain, baseSepolia)
  }
})

test('mainnet is named, never guessed', () => {
  const r = resolveLaunchpadNetwork({ network: 'base' })
  assert.equal(r.isTestnet, false)
  assert.equal(r.chain, base)
  assert.equal(r.chain.id, 8453)
  assert.equal(r.preconfChain, basePreconf)
  assert.throws(() => resolveLaunchpadNetwork({ network: 'mainnet' }), /unknown network/)
  assert.throws(() => resolveLaunchpadNetwork({ network: 'giwa' }), /unknown network/)
})

test('the caller\'s own RPC endpoints replace the public ones', () => {
  const r = resolveLaunchpadNetwork({ network: 'base', rpcUrl: ' https://rpc.example ', preconfRpcUrl: 'https://flash.example' })
  assert.equal(r.chain.id, 8453)
  assert.equal(r.chain.rpcUrls.default.http[0], 'https://rpc.example')
  assert.equal(r.preconfChain.rpcUrls.default.http[0], 'https://flash.example')
  assert.equal(base.rpcUrls.default.http[0], 'https://mainnet.base.org') // the shared definition is left alone
  assert.equal(resolveLaunchpadNetwork({ rpcUrl: '  ' }).chain, baseSepolia)
  assert.throws(() => resolveLaunchpadNetwork({ rpcUrl: 'ws://x' }), /RPC URL/)
  assert.throws(() => resolveLaunchpadNetwork({ preconfRpcUrl: 'nope' }), /Flashblocks/)
  const own = resolveLaunchpadNetwork({ preconfRpcUrl: 'https://flash.example' })
  assert.equal(own.preconfChain.id, baseSepoliaPreconf.id)
  assert.equal(own.preconfChain.rpcUrls.default.http[0], 'https://flash.example')
})

// ---- token address prediction and salt mining ----
// Fixture values were produced on anvil against the compiled LaunchTokenDeployer (deployed at the first anvil
// CREATE address): `tokenInitCodeHash(genesis)` and `predictTokenAddress(scopedSalt, genesis)`.

const noTax = { creatorAllocationShare: 0, burnAllocationShare: 0, dividendAllocationShare: 0, integratorAllocationShare: 0, minimumDividendHolding: 0n }
const tax5Split: TaxConfiguration = {
  ...noTax,
  buyTaxRate: pct(5),
  sellTaxRate: pct(5),
  creatorAllocationShare: 50_000_000,
  burnAllocationShare: 25_000_000,
  dividendAllocationShare: 25_000_000,
  minimumDividendHolding: 10n ** 22n,
}
const SENDER: Address = '0x3333333333333333333333333333333333333333'
const DEPLOYER: Address = '0x5FbDB2315678afecb367f032d93F642f64180aa3'
const FACTORY: Address = '0x1111111111111111111111111111111111111111'
const HOOK: Address = '0x2222222222222222222222222222222222222acc'
const INIT_CODE_HASH: Hex = '0x067c7095215e0ae9b04d46ba2f1daaab176d6650c86115f6de63db9fdda438af'
const ZERO_SALT: Hex = `0x${'00'.repeat(32)}`
const fixtureParams = buildLaunchParams({
  sender: SENDER,
  name: 'Test',
  symbol: 'TST',
  contractURI: 'ipfs://x',
  creatorSalt: ZERO_SALT,
  configVersion: 1,
  deadline: 1,
  tax: tax5Split,
  metadataEditable: true,
  metadata: { website: 'https://a', x: '@b' },
})

test('salt scoping is keccak256(abi.encode(sender, creatorSalt))', () => {
  const salt: Hex = `0x${'ab'.repeat(32)}`
  assert.equal(scopedLaunchSalt(SENDER, salt), keccak256(`0x${'00'.repeat(12)}${SENDER.slice(2)}${'ab'.repeat(32)}`))
})

test('the init code hash matches the deployer for the compiled LaunchToken', (t) => {
  const artifact = new URL('../../../contracts/out/LaunchToken.sol/LaunchToken.json', import.meta.url)
  if (!existsSync(artifact)) return t.skip('contracts not built')
  const creationCode = JSON.parse(readFileSync(artifact, 'utf8')).bytecode.object as Hex
  const genesis = launchTokenGenesis(fixtureParams, { factory: FACTORY, hook: HOOK })
  assert.equal(genesis.metadataAuthority, FACTORY)
  assert.equal(genesis.dividendsEnabled, true)
  assert.equal(launchTokenInitCodeHash(creationCode, genesis), INIT_CODE_HASH)
})

test('the miner finds the 0xdc7d address the deployer predicts', () => {
  const mined = mineCreatorSalt({ creator: SENDER, deployer: DEPLOYER, initCodeHash: INIT_CODE_HASH, startSalt: ZERO_SALT })
  assert.ok(mined)
  assert.equal(mined.creatorSalt, '0x00000000000000000000000000000000000000000000000000000000000000d3')
  assert.equal(mined.iterations, 0xd3 + 1)
  assert.equal(mined.scopedSalt, '0xedb5bd4dfc5010928ec4de52bf2fea00ef6293027a5aa948ef79cc2136528508')
  assert.equal(mined.token, '0x3935ad6B15d2625C6a8649821E28fC0694f2DC7D') // = deployer.predictTokenAddress on anvil
  assert.equal(Number(BigInt(mined.token) & 0xffffn), TOKEN_ADDRESS_SUFFIX)
  assert.deepEqual(predictLaunchToken({ deployer: DEPLOYER, sender: SENDER, creatorSalt: mined.creatorSalt, initCodeHash: INIT_CODE_HASH }), {
    scopedSalt: mined.scopedSalt,
    token: mined.token,
  })
  // Deterministic, and a different sender gets a different address for the same salt.
  assert.deepEqual(mineCreatorSalt({ creator: SENDER, deployer: DEPLOYER, initCodeHash: INIT_CODE_HASH, startSalt: ZERO_SALT }), mined)
  const other = predictLaunchToken({ deployer: DEPLOYER, sender: FACTORY, creatorSalt: mined.creatorSalt, initCodeHash: INIT_CODE_HASH })
  assert.notEqual(other.token, mined.token)
})

test('the miner respects maxIterations and the async miner yields in batches', async () => {
  assert.equal(mineCreatorSalt({ creator: SENDER, deployer: DEPLOYER, initCodeHash: INIT_CODE_HASH, startSalt: ZERO_SALT, maxIterations: 100 }), undefined)
  const progress: number[] = []
  const found = await mineCreatorSaltAsync({
    creator: SENDER,
    deployer: DEPLOYER,
    initCodeHash: INIT_CODE_HASH,
    startSalt: ZERO_SALT,
    batch: 64,
    onProgress: (n) => progress.push(n),
  })
  assert.equal(found?.creatorSalt, '0x00000000000000000000000000000000000000000000000000000000000000d3')
  assert.deepEqual(progress, [64, 128, 192])
  const ac = new AbortController()
  ac.abort()
  await assert.rejects(mineCreatorSaltAsync({ creator: SENDER, deployer: DEPLOYER, initCodeHash: INIT_CODE_HASH, signal: ac.signal }))
})

// ---- tax preview (FeeMath twin). Rates below were also checked against LaunchValidation.previewTaxConfiguration
// on anvil (bit-for-bit). Reference policy: bounds 1-10%, protocol 10% of tax clamped to 0.2%-1%. ----

const creatorOnly = (rate: number): TaxConfiguration => ({ ...noTax, buyTaxRate: rate, sellTaxRate: rate, creatorAllocationShare: 100_000_000 })
const R = (percent: number) => (BigInt(Math.round(percent * 1e6)) * RATE_SCALE) / (100n * 1_000_000n)

test('protocol share is clamped to 0.2%..1% of volume', () => {
  const p = P.protocolFeeConfiguration
  const S2 = PERCENTAGE_SCALE * PERCENTAGE_SCALE
  assert.equal((protocolRateNumerator(pct(1), p) * RATE_SCALE) / S2, R(0.2)) // 0.1% -> floored to 0.2%
  assert.equal((protocolRateNumerator(pct(2), p) * RATE_SCALE) / S2, R(0.2)) // exactly 0.2%
  assert.equal((protocolRateNumerator(pct(5), p) * RATE_SCALE) / S2, R(0.5)) // 10% of the tax
  assert.equal((protocolRateNumerator(pct(7.77), p) * RATE_SCALE) / S2, R(0.777))
  assert.equal((protocolRateNumerator(pct(10), p) * RATE_SCALE) / S2, R(1)) // capped
  assert.equal(protocolRateNumerator(0, p), 0n)
})

test('previewTax at 1% / 5% / 10%', () => {
  const t1 = previewTax(creatorOnly(pct(1)), P)
  assert.deepEqual(t1.buy.rates, { protocolRate: R(0.2), creatorRate: R(0.8), burnRate: 0n, dividendRate: 0n, integratorRate: 0n, surchargeRate: 0n, quoteRate: R(1) })
  assert.equal(t1.dividendsEnabled, false)
  assert.deepEqual(t1.sell.percent, { total: 1, protocol: 0.2, creator: 0.8, burn: 0, dividend: 0, integrator: 0, surcharge: 0 })

  const t5 = previewTax(tax5Split, P)
  assert.equal(t5.dividendsEnabled, true)
  assert.deepEqual(t5.buy.rates, { protocolRate: R(0.5), creatorRate: R(2.25), burnRate: R(1.125), dividendRate: R(1.125), integratorRate: 0n, surchargeRate: 0n, quoteRate: R(3.875) })

  const t10 = previewTax({ ...noTax, buyTaxRate: pct(10), sellTaxRate: pct(3), creatorAllocationShare: 33_333_333, burnAllocationShare: 33_333_333, integratorAllocationShare: 33_333_334 }, P)
  assert.equal(t10.buy.rates.protocolRate, R(1))
  assert.equal(t10.buy.rates.creatorRate, 29_999_999_700_000_000_000_000n) // 9% * 33.333333%
  assert.equal(t10.buy.rates.integratorRate, 30_000_000_600_000_000_000_000n)
  assert.equal(t10.buy.rates.quoteRate + t10.buy.rates.burnRate, R(10))
  assert.equal(t10.sell.rates.protocolRate, R(0.3)) // 10% of the 3% sell tax, above the floor
})

test('previewTax rejects what the factory rejects', () => {
  const err = (name: string) => (e: unknown) => e instanceof FeeMathError && e.error === name
  assert.throws(() => previewTax(creatorOnly(pct(11)), P), err('InvalidTaxConfiguration')) // above bounds
  assert.throws(() => previewTax(creatorOnly(pct(0.5)), P), err('InvalidTaxConfiguration')) // below bounds
  assert.throws(() => previewTax({ ...creatorOnly(pct(2)), creatorAllocationShare: 90_000_000 }, P), err('InvalidTaxConfiguration')) // shares != 100%
  assert.throws(
    () => previewTax({ ...creatorOnly(pct(2)), creatorAllocationShare: 90_000_000, dividendAllocationShare: 10_000_000, minimumDividendHolding: 1n }, P),
    err('InvalidMinimumDividendHoldingRequirement'),
  )
  assert.throws(() => previewTax({ ...creatorOnly(pct(2)), minimumDividendHolding: 10n ** 22n }, P), err('InvalidTaxConfiguration')) // holding without dividends
})

test('swap fees: exact-in and exact-out on both sides', () => {
  const rates = previewTax(creatorOnly(pct(5)), P).buy.rates // quote 5%, burn 0
  const ONE = 10n ** 18n
  // Exact-in buy: 5% of the gross input.
  assert.deepEqual(previewSwapFee({ rates, isBuy: true, exactOutput: false, amount: ONE, poolUnspecified: 123n }), {
    quoteIsSpecified: true, specifiedFee: 5n * 10n ** 16n, unspecifiedFee: 0n, quoteFee: 5n * 10n ** 16n, burnFee: 0n,
  })
  // Exact-out sell of 1 ETH net: grossed up with one denominator, rounded up.
  assert.equal(previewSwapFee({ rates, isBuy: false, exactOutput: true, amount: ONE }).specifiedFee, 52_631_578_947_368_422n)
  // Exact-in sell: the quote fee comes off the pool's output.
  assert.equal(previewSwapFee({ rates, isBuy: false, exactOutput: false, amount: ONE, poolUnspecified: 2n * ONE }).quoteFee, 10n ** 17n)
  // Exact-out buy: the quote fee is added to the pool's input, rounded up.
  assert.equal(previewSwapFee({ rates, isBuy: true, exactOutput: true, amount: ONE, poolUnspecified: 19n * ONE }).quoteFee, ONE)

  // Burn allocation: the token leg pays burnRate / (1 - quoteRate) of what the pool outputs on an exact-in buy.
  const split = previewTax(tax5Split, P).buy.rates
  const f = previewSwapFee({ rates: split, isBuy: true, exactOutput: false, amount: ONE, poolUnspecified: 1_000_000n * ONE })
  assert.equal(f.quoteFee, 3_875n * 10n ** 13n)
  assert.equal(f.burnFee, (1_000_000n * ONE * R(1.125)) / (RATE_SCALE - R(3.875)))
})

test('fee splits: quote buckets and creator slots', () => {
  const rates = previewTax(tax5Split, P).buy.rates
  assert.deepEqual(splitQuoteFee(3_875n * 10n ** 13n, rates), {
    protocol: 5n * 10n ** 15n, surcharge: 0n, creator: 225n * 10n ** 14n, dividend: 1125n * 10n ** 13n, integrator: 0n,
  })
  assert.deepEqual(splitCreatorFee(1000n, [{ relativeWeightBps: 3333 }, { relativeWeightBps: 3333 }, { relativeWeightBps: 3334 }]), [333n, 333n, 334n])
  assert.deepEqual(splitCreatorFee(1001n, []), [1001n])
})

test('anti-snipe surcharge decays linearly over the window', () => {
  const tax = creatorOnly(pct(5))
  const at = (dt: bigint) => antiSnipeSurcharge(pct(5), 99_000_000, 1000n, 20, 1000n + dt, true)
  assert.equal(at(0n), 94_000_000n)
  assert.equal(at(10n), 47_000_000n)
  assert.equal(at(19n), 4_700_000n)
  assert.equal(at(20n), 0n)
  const live = { enabled: true, launchTime: 1000n, now: 1000n }
  assert.equal(sideRates(tax, P, true, live).quoteRate, R(99))
  assert.equal(sideRates(tax, P, true, { ...live, exempt: true }).quoteRate, R(5))
  assert.equal(previewTax(tax, P, { antiSnipe: { ...live, now: 1010n } }).buy.percent.surcharge, 47)
  assert.equal(exactOutputRestricted(tax, P, true, { ...live, now: 1019n }), true)
  assert.equal(exactOutputRestricted(tax, P, true, { ...live, now: 1020n }), false)
  assert.equal(exactOutputRestricted(tax, P, true, { ...live, enabled: false }), false)
})

// ---- opening market cap ----

test('opening market cap at tick -198600 with ETH at 3,000 USD, and back', () => {
  const m = openingMarketCap({ startTickToken0Frame: -198_600, quoteUsd: 3_000 })
  const expected = 1e9 * 1.0001 ** -198_600 * 3_000
  assert.ok(Math.abs(m.marketCapUsd! - expected) / expected < 1e-9)
  assert.ok(m.marketCapUsd! > 7_000 && m.marketCapUsd! < 7_300, String(m.marketCapUsd))
  assert.equal(m.startTick, 198_600) // ETH sorts first, so the token is currency1 and the tick is negated
  assert.equal(startTickForMarketCap({ marketCapUsd: m.marketCapUsd!, quoteUsd: 3_000 }), -198_600)
  // Same opening cap whichever way the token sorts; unaligned ticks truncate toward zero.
  assert.equal(openingMarketCap({ startTickToken0Frame: -198_600, tokenIsCurrency0: true, quoteUsd: 3_000 }).marketCapUsd, m.marketCapUsd)
  assert.equal(alignedStartTick(-198_650, true), -198_600)
  assert.equal(alignedStartTick(-198_650, false), 198_600)
  // A 6-decimal stable quote: tick -400600 opens near 4,000 USD.
  const usdc = openingMarketCap({ startTickToken0Frame: -400_600, quoteDecimals: 6, quoteUsd: 1 })
  assert.ok(usdc.marketCapUsd! > 3_500 && usdc.marketCapUsd! < 4_500, String(usdc.marketCapUsd))
  assert.equal(startTickForMarketCap({ marketCapUsd: usdc.marketCapUsd!, quoteUsd: 1, quoteDecimals: 6 }), -400_600)
  // Doubling the cap moves the tick by ln 2 / ln 1.0001 ~ 6931, i.e. ~35 spacings.
  assert.equal(startTickForMarketCap({ marketCapUsd: 2 * m.marketCapUsd!, quoteUsd: 3_000 }), -198_600 + 7_000)
})

// ---- pools ----

test('pool id is keccak256(abi.encode(PoolKey)) with fee 0 and hooks = LaunchHook', () => {
  const token: Address = '0x3935ad6B15d2625C6a8649821E28fC0694f2DC7D'
  const flat = (c0: Address, c1: Address) =>
    keccak256(
      encodeAbiParameters(
        [{ type: 'address' }, { type: 'address' }, { type: 'uint24' }, { type: 'int24' }, { type: 'address' }],
        [c0, c1, 0, 200, HOOK],
      ),
    )
  assert.equal(launchPoolId(token, zeroAddress, HOOK), flat(zeroAddress, token))
  const high: Address = '0xffffffffffffffffffffffffffffffffffffff01'
  assert.equal(quoteIsCurrency0(high, token), false)
  assert.deepEqual(launchPoolKey(token, high, HOOK), { currency0: token, currency1: high, fee: 0, tickSpacing: 200, hooks: HOOK })
  assert.equal(launchPoolId(token, high, HOOK), flat(token, high))
  // sqrtPriceX96 = 2^96 is price 1 both ways.
  assert.equal(launchPoolPrice(2n ** 96n, true), 10n ** 18n)
  assert.equal(launchPoolPrice(2n ** 96n, false), 10n ** 18n)
})

// ---- LaunchParams ----

test('buildLaunchParams fills defaults and encodes for createLaunch', () => {
  const p = buildLaunchParams({ sender: SENDER, name: 'A', symbol: 'A', creatorSalt: ZERO_SALT, configVersion: 3n, tax: creatorOnly(pct(2)) })
  assert.equal(p.creator, SENDER)
  assert.equal(p.creatorFeeRecipient, SENDER)
  assert.equal(p.integratorFeeRecipient, zeroAddress)
  assert.equal(p.quoteToken, zeroAddress)
  assert.deepEqual(p.feeSlots, [])
  assert.equal(p.expectedConfigVersion, 3n)
  assert.ok(p.deadline > BigInt(Math.floor(Date.now() / 1000)))
  assert.deepEqual([fixtureParams.metadataKeys, fixtureParams.metadataValues], [['website', 'x'], ['https://a', '@b']])
  encodeFunctionData({ abi: launchFactoryAbi, functionName: 'createLaunch', args: [p] })
  const slot = (w: number, isCreator = false) => ({ recipient: SENDER, admin: SENDER, relativeWeightBps: w, isCreator })
  assert.throws(() => buildLaunchParams({ sender: SENDER, name: 'A', symbol: 'A', creatorSalt: ZERO_SALT, configVersion: 1, tax: creatorOnly(pct(2)), feeSlots: [slot(5000)] }), /sum/)
  assert.throws(() => buildLaunchParams({ sender: SENDER, name: '', symbol: 'A', creatorSalt: ZERO_SALT, configVersion: 1, tax: creatorOnly(pct(2)) }), /name/)
  assert.throws(
    () => buildLaunchParams({ sender: SENDER, name: 'A', symbol: 'A', creatorSalt: ZERO_SALT, configVersion: 1, tax: { ...creatorOnly(pct(2)), creatorAllocationShare: 0, integratorAllocationShare: 100_000_000 } }),
    /integrator/,
  )
  buildLaunchParams({ sender: SENDER, name: 'A', symbol: 'A', creatorSalt: ZERO_SALT, configVersion: 1, tax: creatorOnly(pct(2)), feeSlots: [slot(6000, true), slot(4000)] })
})

// ---- deployments ----

test('deployments: only a complete file is returned', () => {
  assert.equal(getLaunchpadDeployment(1), undefined)
  assert.ok(launchpadDeploymentMissingKeys({ factory: '0x9E08fEC7891fA2F187DB8D74c1390cF86700F736', chainId: 8453 }).includes('tokenDeployer'))
  const a = (n: number) => `0x${n.toString(16).padStart(40, '0')}`
  const full: Record<string, unknown> = { genesisPoolId: `0x${'11'.repeat(32)}`, startBlock: 1, chainId: 7 }
  for (const [i, k] of ['factory', 'hook', 'escrow', 'tokenDeployer', 'dividendImpl', 'dividendDeployer', 'claimHelper', 'operationsLib', 'announcements', 'swapRouter', 'launchBuyAdapter', 'shieldRouter', 'incoWrapperFactory', 'incoCommonVault', 'sanctionsOracle', 'poolManager', 'stateView', 'quoter', 'weth', 'usdc', 'genesis', 'admin', 'treasury', 'priceUpdater', 'deployer'].entries())
    full[k] = a(i + 1)
  assert.deepEqual(launchpadDeploymentMissingKeys(full), [])
  // a zero address is a value (no USDC, no price updater, no shield on a local chain); a missing key is not
  assert.deepEqual(launchpadDeploymentMissingKeys({ ...full, usdc: a(0) }), [])
  const { shieldRouter: _, ...withoutShield } = full
  assert.deepEqual(launchpadDeploymentMissingKeys(withoutShield), ['shieldRouter'])
})

test('ethUsdPriceRpcUrl: the caller override when it is an http(s) URL, else the public default', async () => {
  const { ethUsdPriceRpcUrl, ETH_USD_PRICE_RPC } = await import('./pool.ts')
  assert.equal(ethUsdPriceRpcUrl(), ETH_USD_PRICE_RPC)
  assert.equal(ethUsdPriceRpcUrl(''), ETH_USD_PRICE_RPC)
  assert.equal(ethUsdPriceRpcUrl('  '), ETH_USD_PRICE_RPC)
  assert.equal(ethUsdPriceRpcUrl('not a url'), ETH_USD_PRICE_RPC)
  assert.equal(ethUsdPriceRpcUrl(' https://l1.example/rpc '), 'https://l1.example/rpc')
})
