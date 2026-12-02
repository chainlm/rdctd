// Against a local fork of GIWA Sepolia with the live launchpad (contracts/deployments/launchpad/91342.json):
//   anvil --fork-url https://sepolia-rpc.giwa.io --chain-id 91342 --port 8591
// Real factory, real chain module (multicall, simulate, send, receipt); prices and alerts are fakes. The keeper key
// is a fresh random one funded with anvil_setBalance (anvil's default keys are used by other contracts on this
// chain). Skipped when the fork is not running (FORK_RPC_URL overrides the address).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  getLaunchpadDeployment,
  giwaSepolia,
  launchFactoryAbi,
  NATIVE_QUOTE,
  openingMarketCap,
  startTickForMarketCap,
} from '@ballast/sdk'
import { createPublicClient, createWalletClient, decodeFunctionData, http, parseEther, toHex, type Address } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { ChainRevert, createKeeperChain, GAS_LIMIT, gasLimitFor, type KeeperChain } from '../src/chain.ts'
import { createKeeper } from '../src/keeper.ts'
import { log, silent } from '../src/log.ts'
import type { PriceResult } from '../src/prices.ts'
import type { QuoteList } from '../src/quotes.ts'
import { POLICY } from './helpers.ts'

const RPC = process.env.FORK_RPC_URL ?? 'http://127.0.0.1:8591'

async function forkUp(): Promise<boolean> {
  try {
    const res = await fetch(RPC, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
      signal: AbortSignal.timeout(2_000),
    })
    const j = (await res.json()) as { result?: string }
    return Number(j.result) === 91342
  } catch {
    return false
  }
}

const up = await forkUp()

test(
  'keeper against the forked live factory',
  { skip: !up && `no fork at ${RPC}`, timeout: 180_000 },
  async (t) => {
    const deployment = getLaunchpadDeployment(91342)!
    const pub = createPublicClient({ chain: giwaSepolia, transport: http(RPC) })
    const rpc = (method: string, params: unknown[]) =>
      pub.request({ method: method as never, params: params as never })
    const f = { address: deployment.factory, abi: launchFactoryAbi } as const
    const fund = (a: Address) => rpc('anvil_setBalance', [a, toHex(parseEther('1'))])

    const key = generatePrivateKey()
    const keeperAddr = privateKeyToAccount(key).address
    await fund(keeperAddr)
    const mkChain = (k = key) =>
      createKeeperChain({
        rpcUrl: RPC,
        chain: giwaSepolia,
        privateKey: k,
        factory: deployment.factory,
        maxFeeWei: 100n * 10n ** 9n,
      })
    const chain = mkChain()

    const clock = { now: Date.now() }
    const alerts: string[] = []
    let price: PriceResult = { ok: false, reason: 'chainlink_unavailable', detail: 'unset' }
    const setEth = (ethUsd: number) => {
      price = { ok: true, ethUsd, chainlink: ethUsd, spot: ethUsd, rpcHost: 'fake', roundAgeS: 1 }
    }
    const mkKeeper = (c: KeeperChain) =>
      createKeeper({
        chain: c,
        prices: async () => price,
        alert: async (a) => void alerts.push(a),
        log: process.env.KEEPER_TEST_LOG ? log : silent,
        now: () => clock.now,
        settings: {
          base: [{ address: NATIVE_QUOTE, name: 'ETH' }],
          policy: POLICY,
          dryRun: false,
          minBalanceWei: 10n ** 15n,
          alertCooldownMs: 6 * 3600_000,
          intervalMs: 300_000,
        },
      })
    const keeper = mkKeeper(chain)
    const gap = () => {
      clock.now += POLICY.minGapS * 1000
    }
    const state = async () => {
      const [cfg, rev] = await Promise.all([
        pub.readContract({ ...f, functionName: 'quoteConfig', args: [NATIVE_QUOTE] }),
        pub.readContract({ ...f, functionName: 'quoteRevision', args: [NATIVE_QUOTE] }),
      ])
      return { tick: cfg[2], revision: rev }
    }
    const nonce = () => pub.getTransactionCount({ address: keeperAddr })

    await t.test('not yet the updater: idle, one alert', async () => {
      assert.notEqual(
        (await pub.readContract({ ...f, functionName: 'priceUpdater' })).toLowerCase(),
        keeperAddr.toLowerCase(),
      )
      setEth(3000)
      gap()
      assert.equal((await keeper.cycle()).outcome, 'idle')
      assert.equal((await keeper.cycle()).outcome, 'idle')
      assert.equal(alerts.length, 1)
    })

    await t.test('the owner makes it priceUpdater (impersonated)', async () => {
      const owner = await pub.readContract({ ...f, functionName: 'owner' })
      await rpc('anvil_impersonateAccount', [owner])
      await fund(owner)
      const w = createWalletClient({ chain: giwaSepolia, transport: http(RPC), account: owner })
      const hash = await w.writeContract({ ...f, functionName: 'setPriceUpdater', args: [keeperAddr] })
      assert.equal((await pub.waitForTransactionReceipt({ hash })).status, 'success')
      await rpc('anvil_stopImpersonatingAccount', [owner])
      assert.equal(
        (await pub.readContract({ ...f, functionName: 'priceUpdater' })).toLowerCase(),
        keeperAddr.toLowerCase(),
      )
    })

    const before = await state()
    const inBand =
      POLICY.targetMcapUsd / openingMarketCap({ startTickToken0Frame: before.tick }).marketCapInQuote

    await t.test('in band: the cycle does nothing', async () => {
      setEth(inBand * 1.01)
      gap()
      const rep = await keeper.cycle()
      assert.equal(rep.outcome, 'done')
      assert.equal(rep.decisions[0]!.decision.kind, 'hold')
      assert.equal(await nonce(), 0)
      assert.deepEqual(await state(), before)
    })

    await t.test('a moved price: exactly one setQuoteStartTick, right tick and revision', async () => {
      const moved = inBand * 1.1
      setEth(moved)
      gap()
      const rep = await keeper.cycle()
      assert.equal(rep.sent.length, 1)
      assert.equal(await nonce(), 1)
      const after = await state()
      assert.equal(after.tick, startTickForMarketCap({ marketCapUsd: POLICY.targetMcapUsd, quoteUsd: moved }))
      assert.notEqual(after.tick, before.tick)
      assert.equal(after.revision, before.revision + 1n)
      const receipt = await pub.getTransactionReceipt({ hash: rep.sent[0]! })
      assert.equal(receipt.to?.toLowerCase(), deployment.factory.toLowerCase())
      assert.ok(receipt.gasUsed < GAS_LIMIT, `gas ${receipt.gasUsed}`)
      // the next cycle at the same price holds
      gap()
      assert.equal((await keeper.cycle()).decisions[0]!.decision.kind, 'hold')
      assert.equal(await nonce(), 1)
    })

    await t.test('stale revision: decoded, 30 min backoff, nothing sent', async () => {
      const lagging: KeeperChain = {
        ...chain,
        address: chain.address,
        // a read from just before someone else's write
        read: async (q) => {
          const s = await chain.read(q)
          return { ...s, quotes: s.quotes.map((x) => ({ ...x, revision: x.revision - 1n })) }
        },
      }
      const k2 = mkKeeper(lagging)
      setEth(inBand * 1.25)
      gap()
      const at = clock.now
      await k2.cycle()
      assert.equal(k2.quotes.get(NATIVE_QUOTE)!.backoffUntilMs, at + 30 * 60_000)
      assert.equal(await nonce(), 1)
      await assert.rejects(
        chain.simulate([
          {
            quote: NATIVE_QUOTE,
            tick: (await state()).tick + 200,
            expectedRevision: before.revision,
          },
        ]),
        (e) => e instanceof ChainRevert && e.errorName === 'StaleQuoteRevision',
      )
    })

    await t.test('a key that is not the updater is refused by the factory', async () => {
      const other = generatePrivateKey()
      await fund(privateKeyToAccount(other).address)
      const s = await state()
      await assert.rejects(
        mkChain(other).simulate([{ quote: NATIVE_QUOTE, tick: s.tick + 200, expectedRevision: s.revision }]),
        (e) => e instanceof ChainRevert && e.errorName === 'UnauthorizedPriceUpdater',
      )
      // and the factory's own checks on the updater's call
      await assert.rejects(
        chain.simulate([{ quote: NATIVE_QUOTE, tick: s.tick + 100, expectedRevision: s.revision }]),
        (e) => e instanceof ChainRevert && e.errorName === 'MisalignedStartTick',
      )
      await assert.rejects(
        chain.simulate([
          {
            quote: '0x000000000000000000000000000000000000bEEF',
            tick: s.tick,
            expectedRevision: 0n,
          },
        ]),
        (e) => e instanceof ChainRevert && e.errorName === 'QuoteNotRegistered',
      )
    })

    await t.test('every registered quote: one batchSetQuoteStartTicks, sorted, revisions checked', async () => {
      // the quotes the live indexer lists (ETH is the keeper's own); the chain decides which are registered
      const listed: Address[] = [
        '0x0491d01b7baa35acfd321ba73a2d4c713fae3865',
        '0x27c2c223aa4febd40ccc9c63f7e2ccc3bd92cccc',
      ]
      const read = async (a: Address) => {
        const [cfg, rev] = await Promise.all([
          pub.readContract({ ...f, functionName: 'quoteConfig', args: [a] }),
          pub.readContract({ ...f, functionName: 'quoteRevision', args: [a] }),
        ])
        return { registered: cfg[0], decimals: cfg[1], tick: cfg[2], revision: rev }
      }
      const registered: Address[] = []
      for (const a of listed) if ((await read(a)).registered) registered.push(a)
      if (!registered.length) return t.skip('no registered quote besides ETH on this fork')
      // each listed quote at a dollar price 15% above the one its tick opens the target at
      const ethUsd = inBand * 1.15
      const rows = await Promise.all(
        registered.map(async (a) => {
          const q = await read(a)
          const usd =
            POLICY.targetMcapUsd /
            openingMarketCap({ startTickToken0Frame: q.tick, quoteDecimals: q.decimals }).marketCapInQuote
          return { a, q, usd: usd * 1.15 }
        }),
      )
      let usdNow = ethUsd
      const discover = async (): Promise<QuoteList> => ({
        ok: true,
        lagS: 1,
        quotes: rows.map((r) => ({
          address: r.a,
          symbol: r.a.slice(0, 6),
          registered: true,
          ethPerUnitWei: BigInt(Math.round((r.usd / usdNow) * 1e18)),
        })),
      })
      const k = createKeeper({
        chain,
        prices: async () => price,
        discover,
        alert: async (a) => void alerts.push(a),
        log: process.env.KEEPER_TEST_LOG ? log : silent,
        now: () => clock.now,
        settings: {
          base: [{ address: NATIVE_QUOTE, name: 'ETH' }],
          policy: { ...POLICY, maxStepSpacings: 50 },
          dryRun: false,
          minBalanceWei: 10n ** 15n,
          alertCooldownMs: 6 * 3600_000,
          intervalMs: 300_000,
        },
      })
      const eth0 = await state()
      // the reference cycle at today's ETH tick price, then the move
      setEth(POLICY.targetMcapUsd / openingMarketCap({ startTickToken0Frame: eth0.tick }).marketCapInQuote)
      usdNow = price.ok ? price.ethUsd : 0
      await k.cycle()
      setEth(usdNow * 1.15)
      usdNow = price.ok ? price.ethUsd : 0
      gap()
      const n0 = await nonce()
      const rep = await k.cycle()
      assert.equal(rep.sent.length, 1, JSON.stringify(rep.decisions.map((d) => [d.quote, d.decision.kind])))
      assert.equal(await nonce(), n0 + 1)
      assert.equal(rep.updates.length, 1 + registered.length)
      const tx = await pub.getTransaction({ hash: rep.sent[0]! })
      const call = decodeFunctionData({ abi: launchFactoryAbi, data: tx.input })
      assert.equal(call.functionName, 'batchSetQuoteStartTicks')
      const args = (call.args as readonly [readonly { quoteToken: Address }[]])[0]
      for (let i = 1; i < args.length; i++) assert.ok(BigInt(args[i - 1]!.quoteToken) < BigInt(args[i]!.quoteToken))
      const receipt = await pub.getTransactionReceipt({ hash: rep.sent[0]! })
      assert.equal(receipt.status, 'success')
      assert.ok(receipt.gasUsed < gasLimitFor(rep.updates.length), `gas ${receipt.gasUsed}`)
      if (process.env.KEEPER_TEST_LOG) console.log(`batch of ${rep.updates.length}: ${receipt.gasUsed} gas`)
      for (const r of rows) {
        const after = await read(r.a)
        assert.equal(after.revision, r.q.revision + 1n)
        assert.equal(after.tick, startTickForMarketCap({ marketCapUsd: POLICY.targetMcapUsd, quoteUsd: r.usd, quoteDecimals: r.q.decimals }))
      }
      // a batch with one stale revision: the factory names the quote, the keeper decodes it
      const s2 = await read(rows[0]!.a)
      const e2 = await state()
      await assert.rejects(
        chain.simulate([
          { quote: NATIVE_QUOTE, tick: e2.tick + 200, expectedRevision: e2.revision },
          { quote: rows[0]!.a, tick: s2.tick + 200, expectedRevision: s2.revision - 1n },
        ]),
        (e) =>
          e instanceof ChainRevert &&
          e.errorName === 'StaleQuoteRevision' &&
          e.quote?.toLowerCase() === rows[0]!.a.toLowerCase(),
      )
    })
  },
)
