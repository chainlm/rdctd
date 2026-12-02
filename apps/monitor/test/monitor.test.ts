// The monitor: event decoding and alert text, the persisted cursor (no missed and no repeated alert
// across restarts and failed deliveries), the hourly cap, conditions with recovery, the webhook body and the config.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { REFERENCE_TAX_POLICY, type LaunchpadDeployment, type TaxPolicy } from '@rdctd/sdk'
import {
  encodeAbiParameters,
  encodeEventTopics,
  getAddress,
  keccak256,
  toHex,
  zeroAddress,
  type AbiEvent,
  type Address,
  type Hex,
} from 'viem'
import {
  createConditions,
  createSink,
  hourlyCap,
  webhookBody,
  MAX_CONTENT,
  type Sink,
} from '../src/alerts.ts'
import type { ChainReader } from '../src/chain.ts'
import { probeLag, settingsAlerts } from '../src/checks.ts'
import { loadMonitorConfig as loadMonitorConfigWith, parseChecks } from '../src/config.ts'
import {
  adminOnly,
  contractMap,
  decodeLog,
  EVENT_ABIS,
  groupByTx,
  TOPICS,
  type ContractKind,
  type RawLog,
} from '../src/events.ts'
import { formatTx, policyJson, tickMove, type FormatContext, type Snapshot } from '../src/format.ts'
import { createScanner, isRangeError, MAX_DELIVERY_FAILURES } from '../src/scanner.ts'
import { createServer } from 'node:http'
import { createPublicClient } from 'viem'
import { parseRpcUrls, rpcTransport } from '../src/rpc.ts'
import { decodeState, encodeState, memoryStateStore } from '../src/state.ts'

// a deployment of made-up addresses, in the shape the deploy script writes (no chain is read in these tests)
const fake = (n: number) => getAddress(`0x${n.toString(16).padStart(40, '0')}`)
const D: LaunchpadDeployment = {
  factory: fake(0xf1), hook: fake(0xf2), escrow: fake(0xf3), tokenDeployer: fake(0xf4), dividendImpl: fake(0xf5),
  dividendDeployer: fake(0xf6), claimHelper: fake(0xf7), operationsLib: fake(0xf8), announcements: fake(0xf9),
  swapRouter: fake(0xfa), launchBuyAdapter: fake(0xfb), shieldRouter: fake(0xfc), incoWrapperFactory: fake(0xfd),
  incoCommonVault: fake(0xfe), sanctionsOracle: zeroAddress, poolManager: fake(0xe1), stateView: fake(0xe2),
  quoter: fake(0xe3), weth: '0x4200000000000000000000000000000000000006', usdc: fake(0xe4), genesis: fake(0xe5),
  genesisPoolId: `0x${'11'.repeat(32)}`, admin: fake(0xa1), treasury: fake(0xa2), priceUpdater: zeroAddress,
  deployer: fake(0xa3), startBlock: 1000, chainId: 84532,
}
const deploymentOf = (chainId: number) => (chainId === 84532 ? D : undefined)
const loadMonitorConfig = (env: Record<string, string | undefined>) => loadMonitorConfigWith(env, deploymentOf)
const OWNER = getAddress(D.admin)
const STRANGER: Address = '0x1111111111111111111111111111111111111111'
const UPDATER: Address = '0x2222222222222222222222222222222222222222'
const DIVIDEND: Address = '0x3333333333333333333333333333333333333333'
const TOKEN: Address = '0x4444444444444444444444444444444444444444'
const silent = () => {}

const txh = (n: number): Hex => keccak256(toHex(`tx${n}`))

/** A log exactly as eth_getLogs would return it for `name(args)` emitted by `address`. */
function mkLog(
  kind: ContractKind,
  address: Address,
  name: string,
  args: Record<string, unknown>,
  at: { block: number; index: number; tx: number },
): RawLog {
  const ev = EVENT_ABIS[kind].find((e) => e.name === name) as AbiEvent
  const topics = encodeEventTopics({ abi: [ev], eventName: name, args: args as never }) as Hex[]
  const data = encodeAbiParameters(
    ev.inputs.filter((i) => !i.indexed),
    ev.inputs.filter((i) => !i.indexed).map((i) => args[i.name!]),
  )
  return {
    address,
    topics,
    data,
    blockNumber: BigInt(at.block),
    logIndex: at.index,
    transactionHash: txh(at.tx),
  }
}

const ctx = (over: Partial<FormatContext> = {}): FormatContext => ({
  network: 'base-sepolia',
  explorerUrl: 'https://sepolia.basescan.org',
  weth: D.weth,
  tokens: new Map(),
  expected: { owner: OWNER, treasury: OWNER, trusted: [], deployer: D.deployer },
  ...over,
})

const decodeAll = (logs: RawLog[]) => logs.map((l) => decodeLog(l, contractMap(D))).filter((e) => !!e)

test('every watched event exists in the SDK ABIs and has a topic', () => {
  for (const k of Object.keys(TOPICS) as ContractKind[]) assert.equal(TOPICS[k].length, EVENT_ABIS[k].length)
  assert.ok(TOPICS.factory.length >= 20)
})

test('decodes a factory event and ignores other emitters and unwatched topics', () => {
  const l = mkLog(
    'factory',
    D.factory,
    'NativeLaunchFeeUpdated',
    { previousNativeLaunchFee: 5n * 10n ** 14n, newNativeLaunchFee: 10n ** 15n },
    { block: 10, index: 0, tx: 1 },
  )
  const e = decodeLog(l, contractMap(D))!
  assert.equal(e.name, 'NativeLaunchFeeUpdated')
  assert.equal(e.args.newNativeLaunchFee, 10n ** 15n)
  assert.equal(decodeLog({ ...l, address: STRANGER }, contractMap(D)), undefined)
  assert.equal(decodeLog({ ...l, address: D.hook }, contractMap(D)), undefined) // not a hook topic
})

test('one alert per transaction: launch fee change by the owner, with tx link and config version', () => {
  const g = groupByTx(
    decodeAll([
      mkLog(
        'factory',
        D.factory,
        'NativeLaunchFeeUpdated',
        { previousNativeLaunchFee: 5n * 10n ** 14n, newNativeLaunchFee: 10n ** 15n },
        { block: 10, index: 3, tx: 1 },
      ),
      mkLog(
        'factory',
        D.factory,
        'ConfigVersionUpdated',
        { newConfigVersion: 8n },
        { block: 10, index: 2, tx: 1 },
      ),
    ]),
  )
  assert.equal(g.length, 1)
  const { alert } = formatTx(g[0]!, {}, { from: OWNER, to: D.factory }, ctx())
  assert.equal(alert.severity, 'warning')
  assert.match(alert.text, /^base-sepolia: owner action on factory/)
  assert.match(alert.text, /launch fee: 0\.0005 ETH → 0\.001 ETH/)
  assert.match(alert.text, /config version → 8/)
  assert.match(alert.text, new RegExp(`sender: ${OWNER} \\(expected owner\\)`))
  assert.match(alert.text, new RegExp(`tx: https://sepolia.basescan.org/tx/${txh(1)}`))
})

test('an owner action from an unexpected sender is critical', () => {
  const g = groupByTx(
    decodeAll([
      mkLog(
        'factory',
        D.factory,
        'LaunchCreationEnabledUpdated',
        { creationEnabled: false },
        { block: 5, index: 0, tx: 2 },
      ),
    ]),
  )
  const { alert } = formatTx(g[0]!, {}, { from: STRANGER, to: D.factory }, ctx())
  assert.equal(alert.severity, 'critical')
  assert.match(alert.text, /CRITICAL/)
  assert.match(alert.text, /launch creation DISABLED \(was on\)/)
  assert.match(alert.text, new RegExp(`UNEXPECTED SENDER ${STRANGER}`))
})

test('ownership transfer to an unexpected address is flagged; the snapshot follows', () => {
  const g = groupByTx(
    decodeAll([
      mkLog(
        'factory',
        D.factory,
        'OwnershipTransferStarted',
        { previousOwner: OWNER, newOwner: STRANGER },
        { block: 7, index: 0, tx: 3 },
      ),
    ]),
  )
  const { alert, snapshot } = formatTx(g[0]!, { owner: OWNER }, { from: OWNER, to: D.factory }, ctx())
  assert.equal(alert.severity, 'critical')
  assert.match(alert.text, /ownership transfer STARTED/)
  assert.match(alert.text, new RegExp(`${STRANGER} is not the expected owner`))
  assert.equal(snapshot.pendingOwner, STRANGER)
})

test('tax policy: only the changed fields, old → new; a new fee recipient is critical', () => {
  const before = policyJson(REFERENCE_TAX_POLICY)
  const next: TaxPolicy = {
    ...REFERENCE_TAX_POLICY,
    taxFeeBounds: { ...REFERENCE_TAX_POLICY.taxFeeBounds, maximumSellTaxRate: 5_000_000 },
    protocolFeeConfiguration: {
      ...REFERENCE_TAX_POLICY.protocolFeeConfiguration,
      protocolFeeRecipient: STRANGER,
    },
  }
  const g = groupByTx(
    decodeAll([
      mkLog(
        'factory',
        D.factory,
        'TaxPolicyUpdated',
        { configVersion: 9n, policy: next },
        { block: 8, index: 0, tx: 4 },
      ),
    ]),
  )
  const { alert, snapshot } = formatTx(
    g[0]!,
    {
      policy: {
        ...before,
        protocolFeeConfiguration: { ...before.protocolFeeConfiguration, protocolFeeRecipient: OWNER },
      },
    },
    { from: OWNER, to: D.factory },
    ctx(),
  )
  assert.match(alert.text, /sell tax bounds: 1%–10% → 1%–5%/)
  assert.doesNotMatch(alert.text, /buy tax bounds/)
  assert.match(alert.text, new RegExp(`protocol fee recipient \\(treasury\\): ${OWNER} → ${STRANGER}`))
  assert.match(alert.text, /not the expected treasury/)
  assert.equal(alert.severity, 'critical')
  assert.equal(snapshot.policy?.protocolFeeConfiguration.protocolFeeRecipient, STRANGER)
})

test('start tick update by the price updater: info, price move and opening market cap', () => {
  const g = groupByTx(
    decodeAll([
      mkLog(
        'factory',
        D.factory,
        'QuoteStartTickUpdated',
        {
          quoteToken: zeroAddress,
          previousStartTickToken0Frame: -196600,
          newStartTickToken0Frame: -196400,
          revision: 4n,
        },
        { block: 9, index: 0, tx: 5 },
      ),
    ]),
  )
  const { alert } = formatTx(g[0]!, { priceUpdater: UPDATER }, { from: UPDATER, to: D.factory }, ctx())
  assert.equal(alert.severity, 'info')
  assert.match(alert.text, /start tick update on factory/)
  assert.match(alert.text, /start tick of ETH: -196600 → -196400, opening price x1\.0202 \(\+2\.02%\)/)
  assert.match(alert.text, /opening market cap 2\.899 ETH → 2\.957 ETH/)
  assert.match(alert.text, /\(price updater\)/)
  assert.equal(tickMove(0, -200), 'opening price x0.9802 (-1.98%)')
  // the same update from someone else is not expected
  assert.equal(
    formatTx(g[0]!, { priceUpdater: UPDATER }, { from: STRANGER, to: D.factory }, ctx()).alert.severity,
    'critical',
  )
})

test("a launch's own dividend set-up is not an admin action; a later exclusion is", () => {
  const launch = mkLog(
    'factory',
    D.factory,
    'Launched',
    {
      token: TOKEN,
      poolId: keccak256('0x01'),
      originalCreator: STRANGER,
      quoteToken: zeroAddress,
      launchSupply: 10n ** 27n,
      tickSpacing: 200,
    },
    { block: 20, index: 5, tx: 7 },
  )
  const initExcl = mkLog(
    'dividend',
    DIVIDEND,
    'DividendAddressExcluded',
    { taxToken: TOKEN, holder: D.hook },
    { block: 20, index: 2, tx: 7 },
  )
  const laterExcl = mkLog(
    'dividend',
    DIVIDEND,
    'DividendAddressExcluded',
    { taxToken: TOKEN, holder: STRANGER },
    { block: 21, index: 0, tx: 8 },
  )
  const events = [
    decodeLog(launch, contractMap(D))!,
    decodeLog(initExcl, contractMap(D), true)!,
    decodeLog(laterExcl, contractMap(D), true)!,
  ]
  const groups = adminOnly(groupByTx(events))
  assert.equal(groups.length, 1)
  assert.equal(groups[0]!.txHash, txh(8))
  const { alert } = formatTx(
    groups[0]!,
    {},
    { from: OWNER, to: D.factory },
    ctx({ tokens: new Map([[TOKEN.toLowerCase(), { symbol: 'PEPE', decimals: 18 }]]) }),
  )
  assert.match(alert.text, new RegExp(`dividend exclusion ADDED on PEPE \\(${TOKEN}\\): ${STRANGER}`))
})

test('state round-trips and a foreign value reads as no state', () => {
  const s = {
    next: 42_040_100n,
    done: { block: 42_040_120n, logIndex: 7 },
    failures: 2,
    snapshot: { owner: OWNER } as Snapshot,
  }
  assert.deepEqual(decodeState(encodeState(s)), s)
  assert.equal(decodeState('{"next": 5}'), undefined)
  assert.equal(decodeState('not json'), undefined)
  assert.equal(decodeState(undefined), undefined)
})

// ---------------------------------------------------------------------------------------------------------------
// Scanner
// ---------------------------------------------------------------------------------------------------------------

function fakeChain(o: {
  head: bigint
  logs: RawLog[]
  dividends?: Address[]
  senders?: Record<string, Address>
  /** Refuse wider eth_getLogs spans like a limited RPC plan (Nodit: -32604). */
  rangeLimit?: number
}) {
  const calls: { from: bigint; to: bigint; dividends: boolean }[] = []
  const c: ChainReader & { calls: typeof calls; setHead(h: bigint): void } = {
    calls,
    setHead(h) {
      o.head = h
    },
    head: async () => o.head,
    async logs(q) {
      if (o.rangeLimit && q.to - q.from + 1n > BigInt(o.rangeLimit))
        throw Object.assign(new Error('RPC Request failed.'), {
          cause: {
            code: -32604,
            message: 'This request exceeds the allowed block range for your current plan',
          },
        })
      calls.push({ from: q.from, to: q.to, dividends: !q.addresses })
      const addrs = q.addresses?.map((a) => a.toLowerCase())
      return o.logs.filter(
        (l) =>
          l.blockNumber >= q.from &&
          l.blockNumber <= q.to &&
          q.topics.includes(l.topics[0]!) &&
          (!addrs || addrs.includes(l.address.toLowerCase())),
      )
    },
    sender: async (h) => ({ from: o.senders?.[h] ?? OWNER, to: D.factory }),
    snapshot: async () => ({ owner: OWNER }),
    isDividend: async (a) => (o.dividends ?? []).some((d) => d.toLowerCase() === a.toLowerCase()),
    token: async () => undefined,
  }
  return c
}

function fakeSink(failFirst = 0) {
  const sent: string[] = []
  let fails = failFirst
  return {
    sent,
    async send(a: { key: string; text: string }) {
      if (fails > 0) {
        fails--
        return false
      }
      sent.push(a.key)
      return true
    },
  }
}

const feeLog = (block: number, index: number, tx: number, fee: bigint) =>
  mkLog(
    'factory',
    D.factory,
    'NativeLaunchFeeUpdated',
    { previousNativeLaunchFee: 0n, newNativeLaunchFee: fee },
    { block, index, tx },
  )

const scanner = (
  chain: ChainReader,
  store = memoryStateStore(),
  sink: Sink = fakeSink(),
  over: Partial<Parameters<typeof createScanner>[0]> = {},
) =>
  createScanner({
    chain,
    store,
    sink,
    log: silent,
    deployment: D,
    ctx: {
      network: 'base-sepolia',
      weth: D.weth,
      expected: { owner: OWNER, trusted: [], deployer: D.deployer },
    },
    confirmations: 2,
    maxBlockRange: 100,
    maxRangesPerPoll: 10,
    watchDividends: true,
    maxAlertsPerHour: 30,
    ...over,
  })

test('scanner: a first start begins at the safe head (nothing old is replayed), then follows the chain', async () => {
  const chain = fakeChain({ head: 1000n, logs: [feeLog(500, 0, 1, 1n), feeLog(1003, 0, 2, 2n)] })
  const sink = fakeSink()
  const store = memoryStateStore()
  const s = scanner(chain, store, sink)
  let r = await s.poll()
  assert.equal(r.scannedTo, 998n)
  assert.deepEqual(sink.sent, [])
  chain.setHead(1010n)
  r = await s.poll()
  assert.equal(r.scannedTo, 1008n)
  assert.deepEqual(sink.sent, [`tx:${txh(2).toLowerCase()}`])
  assert.equal(decodeState(store.raw())!.next, 1009n)
})

test('scanner: MONITOR_FROM_BLOCK replays, in ranges of maxBlockRange', async () => {
  const chain = fakeChain({ head: 352n, logs: [feeLog(10, 0, 1, 1n), feeLog(250, 0, 2, 2n)] })
  const sink = fakeSink()
  const r = await scanner(chain, memoryStateStore(), sink, { fromBlock: 0n }).poll()
  assert.equal(r.scannedTo, 350n)
  assert.equal(sink.sent.length, 2)
  // 0-99, 100-199, 200-299, 300-350: one eth_getLogs each (all watched topics, the emitters sorted out here)
  assert.deepEqual(
    chain.calls.map((c) => [c.from, c.to]),
    [
      [0n, 99n],
      [100n, 199n],
      [200n, 299n],
      [300n, 350n],
    ],
  )
})

test('scanner: a failed delivery holds the cursor; the restart neither repeats nor misses', async () => {
  // two owner transactions in one block range; the second delivery fails once, then the process "restarts"
  const logs = [feeLog(105, 0, 1, 1n), feeLog(106, 0, 2, 2n), feeLog(107, 0, 3, 3n)]
  const chain = fakeChain({ head: 200n, logs })
  const store = memoryStateStore({ next: 100n, snapshot: {} })
  let sent: string[] = []
  const flaky = {
    async send(a: { key: string }) {
      if (a.key === `tx:${txh(2).toLowerCase()}` && !sent.includes('failed-once')) {
        sent.push('failed-once')
        return false
      }
      sent.push(a.key)
      return true
    },
  }
  const r1 = await scanner(chain, store, flaky).poll()
  assert.equal(r1.held, true)
  const saved = decodeState(store.raw())!
  assert.equal(saved.next, 100n)
  assert.deepEqual(saved.done, { block: 105n, logIndex: 0 })
  assert.equal(saved.failures, 1)
  // new process, same store
  const r2 = await scanner(chain, store, flaky).poll()
  assert.equal(r2.held, false)
  sent = sent.filter((k) => k !== 'failed-once')
  assert.deepEqual(
    sent,
    [txh(1), txh(2), txh(3)].map((h) => `tx:${h.toLowerCase()}`),
  )
  assert.equal(decodeState(store.raw())!.next, 199n)
  // and a third start sends nothing again
  const before = sent.length
  await scanner(chain, store, flaky).poll()
  assert.equal(sent.length, before)
})

test('scanner: a message that keeps failing is dropped after MAX_DELIVERY_FAILURES polls', async () => {
  const chain = fakeChain({ head: 200n, logs: [feeLog(105, 0, 1, 1n), feeLog(106, 0, 2, 2n)] })
  const store = memoryStateStore({ next: 100n, snapshot: {} })
  const s = scanner(chain, store, fakeSink(MAX_DELIVERY_FAILURES))
  for (let i = 1; i < MAX_DELIVERY_FAILURES; i++) assert.equal((await s.poll()).held, true)
  const r = await s.poll()
  assert.equal(r.held, false)
  assert.equal(decodeState(store.raw())!.next, 199n)
})

test('scanner: dividend events count only from the launchpad trackers', async () => {
  const mine = mkLog(
    'dividend',
    DIVIDEND,
    'EmergencyWithdrawal',
    { asset: zeroAddress, recipient: OWNER, amount: 10n ** 18n },
    { block: 150, index: 0, tx: 9 },
  )
  const other = mkLog(
    'dividend',
    STRANGER,
    'EmergencyWithdrawal',
    { asset: zeroAddress, recipient: OWNER, amount: 1n },
    { block: 151, index: 0, tx: 10 },
  )
  const chain = fakeChain({ head: 200n, logs: [mine, other], dividends: [DIVIDEND] })
  const texts: string[] = []
  await scanner(chain, memoryStateStore({ next: 100n, snapshot: {} }), {
    async send(a) {
      texts.push(a.text)
      return true
    },
  }).poll()
  assert.equal(texts.length, 1)
  assert.match(
    texts[0]!,
    /EMERGENCY WITHDRAWAL from dividend tracker 0x3333333333333333333333333333333333333333: 1 ETH to/,
  )
  assert.match(texts[0]!, /CRITICAL/)
})

test('scanner: over the hourly cap, non-critical alerts collapse into one summary; critical ones still go', async () => {
  const logs = [
    ...[1, 2, 3, 4, 5].map((i) => feeLog(100 + i, 0, i, BigInt(i))),
    mkLog(
      'factory',
      D.factory,
      'PriceUpdaterUpdated',
      { previousPriceUpdater: zeroAddress, newPriceUpdater: UPDATER },
      { block: 110, index: 0, tx: 20 },
    ),
  ]
  const chain = fakeChain({ head: 200n, logs })
  const sink = fakeSink()
  await scanner(chain, memoryStateStore({ next: 100n, snapshot: {} }), sink, { maxAlertsPerHour: 2 }).poll()
  assert.deepEqual(sink.sent, [
    `tx:${txh(1).toLowerCase()}`,
    `tx:${txh(2).toLowerCase()}`,
    `tx:${txh(20).toLowerCase()}`,
    'suppressed:103',
  ])
})

// ---------------------------------------------------------------------------------------------------------------
// Conditions, sink, probes, settings
// ---------------------------------------------------------------------------------------------------------------

test('conditions: alert after the grace period, once; a reminder later; one recovery message', () => {
  let t = 0
  const c = createConditions({ network: 'base', remindMs: 3_600_000, now: () => t })
  const o = { title: 'api not answering', detail: 'HTTP 502', forMs: 180_000 }
  assert.equal(c.update('http:api', false, o), undefined)
  t = 120_000
  assert.equal(c.update('http:api', false, o), undefined)
  t = 180_000
  assert.equal(c.update('http:api', false, o)?.text, 'base: api not answering for 3 min: HTTP 502')
  t = 240_000
  assert.equal(c.update('http:api', false, o), undefined) // no storm
  assert.deepEqual(c.failing(), ['http:api'])
  t = 180_000 + 3_600_000
  assert.match(c.update('http:api', false, o)!.text, /^base: STILL api not answering for 63 min/)
  t += 60_000
  const rec = c.update('http:api', true, o)!
  assert.equal(rec.key, 'http:api:ok')
  assert.match(rec.text, /^base: RECOVERED api not answering \(was failing for 64 min\)/)
  assert.equal(c.update('http:api', true, o), undefined)
  // a blip shorter than the grace period says nothing, not even a recovery
  c.update('lag', false, { ...o, title: 'lag' })
  assert.equal(c.update('lag', true, { ...o, title: 'lag' }), undefined)
})

test('conditions: an undelivered alert is tried again on the next failing update', () => {
  let t = 0
  const c = createConditions({ network: 'base', remindMs: 3_600_000, now: () => t })
  const o = { title: 'x', forMs: 0 }
  assert.ok(c.update('k', false, o))
  c.unsent('k')
  t = 1
  assert.ok(c.update('k', false, o))
})

test('webhook body: the keeper format, prefixed and capped', async () => {
  const b = webhookBody('hello')
  assert.deepEqual(b, { text: '[monitor] hello', content: '[monitor] hello' })
  assert.equal(webhookBody('x'.repeat(5000)).content.length, MAX_CONTENT)
  const posts: { url: string; body: string }[] = []
  const fetchOk = (async (url: string, init: RequestInit) => {
    posts.push({ url, body: String(init.body) })
    return new Response('ok')
  }) as unknown as typeof fetch
  const sink = createSink({
    url: 'https://hooks.example/abc',
    dryRun: false,
    log: silent,
    fetchImpl: fetchOk,
  })
  assert.equal(await sink.send({ key: 'k', severity: 'info', text: 'hi' }), true)
  assert.deepEqual(JSON.parse(posts[0]!.body), { text: '[monitor] hi', content: '[monitor] hi' })
  const fail = createSink({
    url: 'https://hooks.example/abc',
    dryRun: false,
    log: silent,
    fetchImpl: (async () => new Response('', { status: 500 })) as unknown as typeof fetch,
  })
  assert.equal(await fail.send({ key: 'k', severity: 'info', text: 'hi' }), false)
})

test('dry run prints and never posts', async () => {
  const printed: string[] = []
  let posted = false
  const sink = createSink({
    url: 'https://hooks.example/abc',
    dryRun: true,
    log: silent,
    print: (s) => printed.push(s),
    fetchImpl: (async () => {
      posted = true
      return new Response('')
    }) as unknown as typeof fetch,
  })
  assert.equal(await sink.send({ key: 'k', severity: 'warning', text: 'owner action' }), true)
  assert.equal(posted, false)
  assert.match(printed[0]!, /\[monitor\] owner action/)
})

test('lag probe: over the limit, unknown, and fine', async () => {
  const lagFetch = (body: unknown, status = 200) =>
    (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch
  assert.deepEqual(await probeLag('http://api/lag', 120, lagFetch({ lagSeconds: 5, lagBlocks: 5 })), {
    ok: true,
  })
  assert.match(
    (await probeLag('http://api/lag', 120, lagFetch({ lagSeconds: 400, lagBlocks: 400 }))).detail!,
    /400 s behind the chain, 400 blocks \(limit 120 s\)/,
  )
  assert.match((await probeLag('http://api/lag', 120, lagFetch({ lagSeconds: null }))).detail!, /lag unknown/)
  assert.match((await probeLag('http://api/lag', 120, lagFetch({}, 503))).detail!, /HTTP 503/)
})

test('settings: owner, pending owner, updater and treasury must match', () => {
  const c = createConditions({ network: 'base', remindMs: 3_600_000 })
  const policy = policyJson({
    ...REFERENCE_TAX_POLICY,
    protocolFeeConfiguration: {
      ...REFERENCE_TAX_POLICY.protocolFeeConfiguration,
      protocolFeeRecipient: OWNER,
    },
  })
  const expected = { owner: OWNER, updater: UPDATER, treasury: OWNER }
  assert.deepEqual(
    settingsAlerts({ owner: OWNER, pendingOwner: zeroAddress, priceUpdater: UPDATER, policy }, expected, c),
    [],
  )
  const a = settingsAlerts(
    { owner: STRANGER, pendingOwner: OWNER, priceUpdater: zeroAddress, policy },
    expected,
    c,
  )
  assert.deepEqual(
    a.map((x) => x.key),
    ['owner', 'pending-owner', 'updater'],
  )
  assert.equal(a[0]!.severity, 'critical')
  assert.equal(a[1]!.severity, 'warning') // pending to the expected owner: the normal two-step hand-over
})

test('config: testnet defaults from the deployment JSON; a chain without one is refused', () => {
  const c = loadMonitorConfig({ INDEXER_URL: 'http://api:42069' })
  assert.equal(c.network.chain.id, 84532)
  assert.equal(c.expected.owner, OWNER)
  assert.equal(c.expected.treasury, getAddress(D.treasury))
  assert.equal(c.expected.updater, undefined) // a zero priceUpdater is none
  assert.equal(c.explorerUrl, 'https://sepolia.basescan.org')
  assert.deepEqual(
    c.checks.map((k) => k.name),
    ['api', 'site'],
  )
  assert.equal(c.lagUrl, 'http://api:42069/lag')
  assert.equal(c.enabled, true)
  assert.equal(c.dryRun, false)
  assert.deepEqual(parseChecks('web=http://web:3000/robots.txt, api=https://api.example/health'), [
    { name: 'web', url: 'http://web:3000/robots.txt' },
    { name: 'api', url: 'https://api.example/health' },
  ])
  assert.deepEqual(loadMonitorConfig({ MONITOR_CHECKS: 'none' }).checks, [])
  assert.equal(loadMonitorConfig({ MONITOR_FROM_BLOCK: 'deploy' }).fromBlock, BigInt(D.startBlock))
  assert.equal(loadMonitorConfig({}).fromBlock, undefined)
  assert.throws(() => loadMonitorConfig({ ALERT_WEBHOOK_URL: 'http://plain' }), /https/)
  assert.throws(() => loadMonitorConfig({ MONITOR_EXPECTED_OWNER: 'nope' }), /address/)
  assert.throws(() => loadMonitorConfig({ LAUNCHPAD_NETWORK: 'giwa' }), /unknown network/)
  // mainnet with no deployment JSON yet: refused, never guessed
  assert.throws(() => loadMonitorConfig({ LAUNCHPAD_NETWORK: 'base' }), /no launchpad deployment for chain 8453/)
})

test('hourly cap', () => {
  let t = 0
  const cap = hourlyCap(2, () => t)
  assert.equal(cap.take(), true)
  assert.equal(cap.take(), true)
  assert.equal(cap.take(), false)
  t = 3_600_000
  assert.equal(cap.take(), true)
})

const dbUrl = process.env.MONITOR_TEST_DATABASE_URL
test(
  'Postgres cursor: one monitor_state row per chain, round-trips',
  { skip: !dbUrl && 'MONITOR_TEST_DATABASE_URL not set' },
  async () => {
    const pg = (await import('pg')).default
    const { pgStateStore } = await import('../src/state.ts')
    const pool = new pg.Pool({ connectionString: dbUrl, max: 1 })
    try {
      const a = pgStateStore(pool, 84532)
      await a.load() // the first use creates the table
      await pool.query(`delete from rdctd_app.monitor_state where key in ('monitor:84532', 'monitor:1234')`)
      const b = pgStateStore(pool, 1234)
      assert.equal(await a.load(), undefined)
      const s = { next: 7n, done: { block: 7n, logIndex: 3 }, snapshot: { owner: OWNER } as Snapshot }
      await a.save(s)
      await a.save({ ...s, next: 8n, done: undefined })
      assert.deepEqual(await a.load(), {
        next: 8n,
        done: undefined,
        failures: undefined,
        snapshot: { owner: OWNER },
      })
      assert.equal(await b.load(), undefined)
    } finally {
      await pool
        .query(`delete from rdctd_app.monitor_state where key in ('monitor:84532', 'monitor:1234')`)
        .catch(() => {})
      await pool.end()
    }
  },
)

test('scanner: a "block range too large" refusal halves the span and goes on', async () => {
  const chain = fakeChain({
    head: 142n,
    logs: [feeLog(105, 0, 1, 1n), feeLog(139, 0, 2, 2n)],
    rangeLimit: 10,
  })
  const sink = fakeSink()
  const ranges: number[] = []
  const r = await scanner(chain, memoryStateStore({ next: 100n, snapshot: {} }), sink, {
    maxBlockRange: 40,
    log: (ev, f) => ev === 'monitor.range_shrunk' && ranges.push(f!.blocks as number),
  }).poll()
  assert.deepEqual(ranges, [20, 10])
  assert.equal(r.scannedTo, 140n)
  assert.equal(sink.sent.length, 2)
  assert.ok(chain.calls.every((c) => c.to - c.from + 1n <= 10n))
  assert.equal(isRangeError(new Error('boom')), false)
  assert.equal(isRangeError({ details: 'query returned more than 10000 results' }), true)
})

test('RPC_URL: one URL or an ordered comma-separated list', () => {
  assert.deepEqual(parseRpcUrls(undefined), ['https://sepolia.base.org'])
  assert.deepEqual(parseRpcUrls(' https://a.example/k , https://sepolia.base.org '), [
    'https://a.example/k',
    'https://sepolia.base.org',
  ])
  assert.throws(() => parseRpcUrls('https://a.example,ftp://b'), /comma-separated/)
  const list = 'https://paid.example/key,https://sepolia.base.org'
  const c = loadMonitorConfig({ RPC_URL: list })
  assert.deepEqual(c.rpcUrls, ['https://paid.example/key', 'https://sepolia.base.org'])
  assert.deepEqual(loadMonitorConfig({ RPC_URL: '' }).rpcUrls, ['https://sepolia.base.org'])
  assert.deepEqual(loadMonitorConfig({ RPC_URL: list, MONITOR_RPC_URL: 'https://m.example' }).rpcUrls, ['https://m.example'])
  assert.equal(rpcTransport('https://a.example', { timeout: 1000, retryCount: 0 })({}).config.type, 'http')
  assert.equal(rpcTransport(c.rpcUrls, { timeout: 1000, retryCount: 0 })({}).config.type, 'fallback')
})

test('RPC fallback: the next URL answers while the first one fails, in order', async () => {
  const hits: string[] = []
  const serve = (name: string, ok: boolean) =>
    new Promise<{ url: string; close: () => void }>((resolve) => {
      const srv = createServer((req, res) => {
        hits.push(name)
        req.resume()
        req.on('end', () => {
          if (!ok) return res.writeHead(500).end('down')
          res
            .writeHead(200, { 'content-type': 'application/json' })
            .end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x10' }))
        })
      }).listen(0, '127.0.0.1', () => {
        const port = (srv.address() as { port: number }).port
        resolve({ url: `http://127.0.0.1:${port}`, close: () => srv.close() })
      })
    })
  const bad = await serve('primary', false)
  const good = await serve('public', true)
  try {
    const client = createPublicClient({
      transport: rpcTransport([bad.url, good.url], { timeout: 2000, retryCount: 0 }),
    })
    assert.equal(await client.getBlockNumber({ cacheTime: 0 }), 16n)
    assert.deepEqual(hits, ['primary', 'public'])
  } finally {
    bad.close()
    good.close()
  }
})

test('scanner: without the dividend trackers, one address-filtered call per range', async () => {
  const chain = fakeChain({ head: 152n, logs: [feeLog(120, 0, 1, 1n)] })
  const sink = fakeSink()
  await scanner(chain, memoryStateStore({ next: 100n, snapshot: {} }), sink, { watchDividends: false }).poll()
  assert.deepEqual(chain.calls, [{ from: 100n, to: 150n, dividends: false }])
  assert.equal(sink.sent.length, 1)
})
