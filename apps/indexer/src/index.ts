import { ponder, type Context } from 'ponder:registry'
import { and, asc, eq, gt, inArray, notInArray } from 'ponder'
import schema from 'ponder:schema'
import { erc20Abi, zeroAddress, type Address, type Hex } from 'viem'
import { dojangGateAbi, launchFactoryAbi, launchPoolPrice, launchTokenAbi, readBuilderCodes, stateViewAbi } from '@ballast/sdk'
import { deployment } from './deployment'
import { ethUsdAt, L1_BLOCK, l1BlockAbi } from './ethusd'
import { toEthWei, type PriceReader } from './quotes'
import { clean, META_KEYS, METADATA_JSON_CAPS, tokenMetadataJson } from './text'

// Event order inside one launch transaction (all same block): token genesis (Transfer to the hook,
// ExtraMetadataUpdated), dividend clone + token DividendInitialized, PoolManager Initialize, hook FeeSlotCreated /
// IntegratorAttributed / PoolRegistered / Seeded, factory LaunchTaxConfigured, Launched, then the optional launch buy.
// Inside one swap: PoolManager Swap, hook Trade, then per bucket FeeEscrow Credited + *TaxCredited, and last the burn
// allocation (Credited to 0x…dEaD + BurnTaxCredited). The Swap inserts the trade row, Trade completes it with the
// quote tax and books every statistic, BurnTaxCredited corrects its token amount.

const DEAD = '0x000000000000000000000000000000000000dead'
const WAD = 10n ** 18n
const CANDLE_INTERVALS = [60, 300, 900, 3600, 14_400, 86_400] as const
const STAT_INTERVALS = [3_600, 86_400] as const

const lc = (a: string) => a.toLowerCase() as Address
const dep = (context: Context) => deployment(context.chain.id)
const jsonOf = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x))

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** The pricing reader for handlers: launches from the index, decimals from the quote table (or the chain), pool
 *  prices read at the block being indexed. */
function priceReader(context: Context): PriceReader {
  const d = dep(context)
  return {
    weth: d.weth,
    stateView: d.stateView,
    async launch(token) {
      const t = await context.db.find(schema.token, { id: token })
      return t ? { priceWei: t.priceWei, quote: t.quote } : null
    },
    async decimals(asset) {
      if (lc(asset) === zeroAddress) return 18
      const row = await context.db.find(schema.quoteAsset, { id: asset })
      if (row) return row.decimals
      const t = await context.db.find(schema.token, { id: asset })
      if (t) return 18
      return Number(await context.client.readContract({ abi: erc20Abi, address: asset, functionName: 'decimals' }).catch(() => 18))
    },
    async sqrtPriceX96(stateView, poolId) {
      if (stateView === zeroAddress) return 0n
      const r = await context.client.readContract({ abi: stateViewAbi, address: stateView, functionName: 'getSlot0', args: [poolId] }).catch(() => null)
      return r ? r[0] : 0n
    },
    // the moment of this block is the Ethereum block it builds on (src/ethusd.ts)
    async ethUsd() {
      const l1Time = await context.client.readContract({ abi: l1BlockAbi, address: L1_BLOCK, functionName: 'timestamp' }).catch(() => null)
      return l1Time ? ethUsdAt(l1Time) : 0n
    },
  }
}

/** `amount` of `quote` in ETH wei, by the quote's price source (src/quotes.ts); 0 for an asset with none. */
async function toEth(context: Context, quote: Address, amount: bigint) {
  return toEthWei(context.chain.id, priceReader(context), quote, amount)
}

async function quoteMeta(context: Context, quote: Address) {
  if (lc(quote) === zeroAddress) return { symbol: 'ETH', decimals: 18 }
  const row = await context.db.find(schema.quoteAsset, { id: quote })
  // any ERC-20's own symbol(): untrusted text (src/text.ts)
  const symbol = clean.symbol(await context.client.readContract({ abi: erc20Abi, address: quote, functionName: 'symbol' }).catch(() => '?'))
  if (row) return { symbol, decimals: row.decimals }
  const decimals = await context.client.readContract({ abi: erc20Abi, address: quote, functionName: 'decimals' }).catch(() => 18)
  return { symbol, decimals: Number(decimals) }
}

const PROTOCOL_ZERO = {
  tokenCount: 0, tradeCount: 0, traderCount: 0, volumeWei: 0n, feesWei: 0n, protocolFeesWei: 0n, creatorFeesWei: 0n,
  dividendFeesWei: 0n, integratorFeesWei: 0n, antiSnipeFeesWei: 0n, dividendsPaidWei: 0n, claimedWei: 0n,
  launchFeesWei: 0n, burnedTokens: 0n,
}
type ProtocolRow = typeof PROTOCOL_ZERO

async function addProtocol(context: Context, v: Partial<ProtocolRow>) {
  await context.db
    .insert(schema.protocol)
    .values({ id: 'global', ...PROTOCOL_ZERO, ...v })
    .onConflictDoUpdate((r) => {
      const next: Record<string, number | bigint> = {}
      for (const [k, x] of Object.entries(v)) next[k] = (r[k as keyof ProtocolRow] as never as bigint) + (x as bigint)
      return next
    })
}

const STAT_BIG = [
  'volumeWei', 'buyVolumeWei', 'sellVolumeWei', 'feesWei', 'protocolFeesWei', 'creatorFeesWei', 'dividendFeesWei',
  'integratorFeesWei', 'antiSnipeFeesWei', 'claimedWei',
] as const
const STAT_INT = ['trades', 'buys', 'sells', 'traders', 'newTraders', 'launched'] as const
type StatDelta = Partial<Record<(typeof STAT_BIG)[number], bigint> & Record<(typeof STAT_INT)[number], number>>

/** Adds `v` to the hourly and daily buckets holding `ts`. */
async function bump(context: Context, ts: number, v: StatDelta) {
  for (const interval of STAT_INTERVALS) {
    const bucket = ts - (ts % interval)
    const init = { interval, bucket } as Record<string, number | bigint>
    for (const k of STAT_BIG) init[k] = v[k] ?? 0n
    for (const k of STAT_INT) init[k] = v[k] ?? 0
    await context.db
      .insert(schema.statBucket)
      .values(init as typeof schema.statBucket.$inferInsert)
      .onConflictDoUpdate((r) => {
        const next: Record<string, number | bigint> = {}
        for (const k of STAT_BIG) if (v[k]) next[k] = r[k] + v[k]!
        for (const k of STAT_INT) if (v[k]) next[k] = r[k] + v[k]!
        return next
      })
  }
}

/** Distinct-trader counts per bucket, first trade ever, lifetime volume. */
async function recordTrader(context: Context, account: Address, ts: number, volume: bigint) {
  const known = await context.db.find(schema.trader, { id: account })
  if (known) {
    await context.db.update(schema.trader, { id: account }).set((r) => ({ volumeWei: r.volumeWei + volume, trades: r.trades + 1 }))
  } else {
    await context.db.insert(schema.trader).values({ id: account, firstTradeAt: ts, volumeWei: volume, trades: 1 })
    await addProtocol(context, { traderCount: 1 })
  }
  for (const interval of STAT_INTERVALS) {
    const bucket = ts - (ts % interval)
    if (await context.db.find(schema.bucketTrader, { interval, bucket, trader: account })) continue
    await context.db.insert(schema.bucketTrader).values({ interval, bucket, trader: account })
    const fresh = known ? 0 : 1
    const init = { interval, bucket } as Record<string, number | bigint>
    for (const k of STAT_BIG) init[k] = 0n
    for (const k of STAT_INT) init[k] = 0
    await context.db
      .insert(schema.statBucket)
      .values({ ...(init as typeof schema.statBucket.$inferInsert), traders: 1, newTraders: fresh })
      .onConflictDoUpdate((r) => ({ traders: r.traders + 1, newTraders: r.newTraders + fresh }))
  }
}

/** Books a trade into the wallet's position (weighted-average cost, see the schema). */
async function recordPosition(context: Context, token: Address, account: Address, isBuy: boolean, quoteAmount: bigint, tokenAmount: bigint, ts: number) {
  if (await isExcluded(context, account)) return
  const p = await context.db.find(schema.position, { token, account })
  if (!p) {
    await context.db.insert(schema.position).values({
      token,
      account,
      held: isBuy ? tokenAmount : 0n,
      costWei: isBuy ? quoteAmount : 0n,
      // selling tokens that were never bought here: the whole proceeds are profit
      realizedWei: isBuy ? 0n : quoteAmount,
      bought: isBuy ? tokenAmount : 0n,
      boughtWei: isBuy ? quoteAmount : 0n,
      sold: isBuy ? 0n : tokenAmount,
      soldWei: isBuy ? 0n : quoteAmount,
      trades: 1,
      firstAt: ts,
      lastAt: ts,
    })
    return
  }
  if (isBuy) {
    await context.db.update(schema.position, { token, account }).set((r) => ({
      held: r.held + tokenAmount,
      costWei: r.costWei + quoteAmount,
      bought: r.bought + tokenAmount,
      boughtWei: r.boughtWei + quoteAmount,
      trades: r.trades + 1,
      lastAt: ts,
    }))
    return
  }
  const used = tokenAmount < p.held ? tokenAmount : p.held
  const costOut = p.held > 0n ? (p.costWei * used) / p.held : 0n
  await context.db.update(schema.position, { token, account }).set((r) => ({
    held: r.held - used,
    costWei: r.costWei - costOut,
    realizedWei: r.realizedWei + quoteAmount - costOut,
    sold: r.sold + tokenAmount,
    soldWei: r.soldWei + quoteAmount,
    trades: r.trades + 1,
    lastAt: ts,
  }))
}

/** The burn allocation of a swap, booked after the trade: a buy received `amount` fewer tokens, a sell gave
 *  `amount` more (for nothing: their cost leaves the position as a realized loss). */
async function burnIntoPosition(context: Context, token: Address, account: Address, isBuy: boolean, amount: bigint) {
  const p = await context.db.find(schema.position, { token, account })
  if (!p) return
  if (isBuy) {
    const cut = amount < p.held ? amount : p.held
    await context.db.update(schema.position, { token, account }).set((r) => ({ held: r.held - cut, bought: r.bought - amount }))
    return
  }
  const used = amount < p.held ? amount : p.held
  const costOut = p.held > 0n ? (p.costWei * used) / p.held : 0n
  await context.db.update(schema.position, { token, account }).set((r) => ({
    held: r.held - used,
    costWei: r.costWei - costOut,
    realizedWei: r.realizedWei - costOut,
    sold: r.sold + amount,
  }))
}

/** `before` is the price just before this trade: a bucket's first trade opens there, so candles show the move. */
async function upsertCandle(context: Context, token: Address, ts: number, before: bigint, price: bigint, volume: bigint, volumeEth: bigint) {
  const hi = price > before ? price : before
  const lo = price < before ? price : before
  for (const interval of CANDLE_INTERVALS) {
    const bucket = ts - (ts % interval)
    await context.db
      .insert(schema.candle)
      .values({ token, interval, bucket, open: before, high: hi, low: lo, close: price, volumeWei: volume, volumeEthWei: volumeEth, trades: 1 })
      .onConflictDoUpdate((row) => ({
        high: price > row.high ? price : row.high,
        low: price < row.low ? price : row.low,
        close: price,
        volumeWei: row.volumeWei + volume,
        volumeEthWei: row.volumeEthWei + volumeEth,
        trades: row.trades + 1,
      }))
  }
}

/** Protocol contracts and sinks: never holders, never positions. */
async function isExcluded(context: Context, account: Address) {
  const a = lc(account)
  if (a === zeroAddress || a === DEAD) return true
  const d = dep(context)
  for (const m of [d.hook, d.escrow, d.poolManager, d.factory, d.swapRouter, d.launchBuyAdapter, d.claimHelper, d.announcements]) {
    if (m !== zeroAddress && a === m) return true
  }
  return !!(await context.db.find(schema.protocolAccount, { id: account }))
}

const mcapOf = (price: bigint, supply: bigint, burned: bigint) => (price * (supply - burned)) / WAD

// ---------------------------------------------------------------------------
// Factory settings and quotes
// ---------------------------------------------------------------------------

/** Re-reads the factory's settings at this block into the `policy` singleton. */
async function refreshPolicy(context: Context, ts: number) {
  const address = dep(context).factory
  const read = <T>(functionName: string) =>
    context.client.readContract({ abi: launchFactoryAbi, address, functionName: functionName as never }) as Promise<T>
  try {
    const [taxPolicy, launchSupply, tickSpacing, nativeLaunchFee, enabled, configVersion, bands, adapter] = await Promise.all([
      read<unknown>('taxPolicy'),
      read<bigint>('launchSupply'),
      read<number>('tickSpacing'),
      read<bigint>('nativeLaunchFee'),
      read<boolean>('launchCreationEnabled'),
      read<bigint>('configVersion'),
      read<unknown>('bandTemplate'),
      read<Address>('launchBuyAdapter'),
    ])
    const row = {
      configVersion: Number(configVersion),
      taxPolicy: jsonOf(taxPolicy),
      launchSupply,
      tickSpacing: Number(tickSpacing),
      nativeLaunchFee,
      launchCreationEnabled: enabled,
      bandTemplate: jsonOf(bands),
      launchBuyAdapter: adapter,
      updatedAt: ts,
    }
    await context.db.insert(schema.policy).values({ id: 'current', ...row }).onConflictDoUpdate(row)
  } catch (err) {
    console.warn('policy read failed', err)
  }
}

for (const name of [
  'TaxPolicyUpdated', 'ConfigVersionUpdated', 'LaunchSupplyUpdated', 'TickSpacingUpdated', 'BandTemplateUpdated',
  'NativeLaunchFeeUpdated', 'LaunchCreationEnabledUpdated', 'LaunchBuyAdapterUpdated',
] as const) {
  ponder.on(`LaunchFactory:${name}`, async ({ event, context }) => refreshPolicy(context, Number(event.block.timestamp)))
}

ponder.on('LaunchFactory:QuoteRegistered', async ({ event, context }) => {
  const { quoteToken, quoteDecimals, startTickToken0Frame, revision } = event.args
  const meta = await quoteMeta(context, quoteToken)
  const row = {
    symbol: meta.symbol,
    decimals: Number(quoteDecimals),
    registered: true,
    startTickToken0Frame: Number(startTickToken0Frame),
    revision: BigInt(revision),
    updatedAt: Number(event.block.timestamp),
  }
  await context.db.insert(schema.quoteAsset).values({ id: quoteToken, ...row }).onConflictDoUpdate(row)
})

ponder.on('LaunchFactory:QuoteStartTickUpdated', async ({ event, context }) => {
  const { quoteToken, newStartTickToken0Frame, revision } = event.args
  if (!(await context.db.find(schema.quoteAsset, { id: quoteToken }))) return
  await context.db
    .update(schema.quoteAsset, { id: quoteToken })
    .set({ startTickToken0Frame: Number(newStartTickToken0Frame), revision: BigInt(revision), updatedAt: Number(event.block.timestamp) })
})

ponder.on('LaunchFactory:QuoteUnregistered', async ({ event, context }) => {
  const { quoteToken, revision } = event.args
  if (!(await context.db.find(schema.quoteAsset, { id: quoteToken }))) return
  await context.db
    .update(schema.quoteAsset, { id: quoteToken })
    .set({ registered: false, revision: BigInt(revision), updatedAt: Number(event.block.timestamp) })
})

ponder.on('LaunchFactory:NativeLaunchFeePaid', async ({ event, context }) => {
  await addProtocol(context, { launchFeesWei: event.args.amount })
  const codes = readBuilderCodes(event.transaction.input)
  if (codes.length) {
    await context.db
      .insert(schema.builderTx)
      .values({
        id: `${event.transaction.hash}-${event.log.logIndex}`,
        codes: codes.slice(0, 4).join(','),
        code: codes[0]!,
        kind: 'launch',
        token: null,
        sender: event.transaction.from,
        currency: zeroAddress,
        feeWei: event.args.amount,
        feeEthWei: event.args.amount,
        volumeWei: 0n,
        volumeEthWei: 0n,
        tradeId: null,
        timestamp: Number(event.block.timestamp),
        block: event.block.number,
        tx: event.transaction.hash,
      })
      .onConflictDoNothing()
  }
})

// ---------------------------------------------------------------------------
// Pools and launches
// ---------------------------------------------------------------------------

ponder.on('PoolManager:Initialize', async ({ event, context }) => {
  const a = event.args
  const hook = dep(context).hook
  if (hook === zeroAddress || lc(a.hooks) !== hook) return
  await context.db
    .insert(schema.pool)
    .values({
      id: a.id,
      currency0: a.currency0,
      currency1: a.currency1,
      tickSpacing: Number(a.tickSpacing),
      initialSqrtPriceX96: a.sqrtPriceX96,
      sqrtPriceX96: a.sqrtPriceX96,
      tick: Number(a.tick),
      seeded: 0n,
    })
    .onConflictDoNothing()
})

ponder.on('LaunchHook:PoolRegistered', async ({ event, context }) => {
  const { poolId, originalCreator, creatorFeeRecipient } = event.args
  if (!(await context.db.find(schema.pool, { id: poolId }))) return
  await context.db.update(schema.pool, { id: poolId }).set({ originalCreator, creatorFeeRecipient })
})

ponder.on('LaunchHook:Seeded', async ({ event, context }) => {
  const { poolId, tokenAmountSeeded } = event.args
  if (!(await context.db.find(schema.pool, { id: poolId }))) return
  await context.db.update(schema.pool, { id: poolId }).set((r) => ({ seeded: r.seeded + tokenAmountSeeded }))
})

ponder.on('LaunchHook:FeeSlotCreated', async ({ event, context }) => {
  const { poolId, slotIndex, recipient, admin, weightBps, isCreator } = event.args
  await context.db
    .insert(schema.feeSlot)
    .values({ poolId, index: Number(slotIndex), recipient, admin, weightBps: Number(weightBps), isCreator, earnedWei: 0n, updatedAt: Number(event.block.timestamp) })
    .onConflictDoNothing()
})

ponder.on('LaunchHook:FeeSlotRecipientUpdated', async ({ event, context }) => {
  const key = { poolId: event.args.poolId, index: Number(event.args.slotIndex) }
  if (!(await context.db.find(schema.feeSlot, key))) return
  await context.db.update(schema.feeSlot, key).set({ recipient: event.args.newRecipient, updatedAt: Number(event.block.timestamp) })
})

ponder.on('LaunchHook:FeeSlotAdminUpdated', async ({ event, context }) => {
  const key = { poolId: event.args.poolId, index: Number(event.args.slotIndex) }
  if (!(await context.db.find(schema.feeSlot, key))) return
  await context.db.update(schema.feeSlot, key).set({ admin: event.args.newAdmin, updatedAt: Number(event.block.timestamp) })
})

/** token.metadata: the keys the site reads plus a few others, bounded (src/text.ts METADATA_JSON_CAPS). Every key
 *  stays in token_metadata; only a bounded slice is read here, however many keys the token has. */
async function metadataJson(context: Context, token: Address) {
  const t = schema.tokenMetadata
  const [known, others] = await Promise.all([
    context.db.sql.select().from(t).where(and(eq(t.token, lc(token)), inArray(t.key, [...META_KEYS]))),
    context.db.sql
      .select()
      .from(t)
      .where(and(eq(t.token, lc(token)), notInArray(t.key, [...META_KEYS])))
      .orderBy(asc(t.key))
      .limit(METADATA_JSON_CAPS.extraKeys * 4), // room for keys skipped as too long
  ])
  return tokenMetadataJson([...known, ...others])
}

/** The token row is created here: the first factory log of a launch, after the pool's Initialize. */
ponder.on('LaunchFactory:LaunchTaxConfigured', async ({ event, context }) => {
  const { poolId, token, configVersion, admittedPolicy: policy, taxConfiguration: tax, integratorFeeRecipient, antiSnipeEnabled } = event.args
  const p = await context.db.find(schema.pool, { id: poolId })
  if (!p) return
  const d = dep(context)
  const ts = Number(event.block.timestamp)
  const tokenIsCurrency0 = lc(p.currency0) === lc(token)
  const quote = (tokenIsCurrency0 ? p.currency1 : p.currency0) as Address
  const read = (functionName: 'name' | 'symbol' | 'contractURI') =>
    context.client.readContract({ abi: launchTokenAbi, address: token, functionName }).catch(() => '') as Promise<string>
  const [rawName, rawSymbol, rawContractURI, rights, verified, qm, metadata, [tracker], pol] = await Promise.all([
    read('name'),
    read('symbol'),
    read('contractURI'),
    context.client.readContract({ abi: launchFactoryAbi, address: d.factory, functionName: 'creatorRights', args: [token] }).catch(() => null),
    d.dojangGate === zeroAddress
      ? Promise.resolve(false)
      : context.client
          .readContract({ abi: dojangGateAbi, address: d.dojangGate, functionName: 'isVerified', args: [p.originalCreator ?? zeroAddress] })
          .catch(() => false),
    quoteMeta(context, quote),
    metadataJson(context, token),
    context.db.sql.select().from(schema.dividend).where(eq(schema.dividend.token, lc(token))).limit(1),
    context.db.find(schema.policy, { id: 'current' }),
  ])
  // creator-chosen strings: no NUL, capped (src/text.ts)
  const name = clean.name(rawName)
  const symbol = clean.symbol(rawSymbol)
  const contractURI = clean.uri(rawContractURI)
  const supply = pol?.launchSupply ?? 10n ** 27n
  const price = launchPoolPrice(p.initialSqrtPriceX96, !tokenIsCurrency0)
  const mcap = mcapOf(price, supply, 0n)
  const r = rights as { currentCreator: Address; creatorFeeRecipient: Address; metadataEditable: boolean } | null
  await context.db.update(schema.pool, { id: poolId }).set({ token })
  await context.db.insert(schema.token).values({
    id: token,
    name,
    symbol,
    contractURI,
    metadata,
    metadataEditable: r?.metadataEditable ?? false,
    creatorOriginal: p.originalCreator ?? r?.currentCreator ?? zeroAddress,
    launcher: lc(event.transaction.from),
    creator: r?.currentCreator ?? p.originalCreator ?? zeroAddress,
    creatorFeeRecipient: r?.creatorFeeRecipient ?? p.creatorFeeRecipient ?? zeroAddress,
    creatorVerified: verified as boolean,
    quote,
    quoteSymbol: qm.symbol,
    quoteDecimals: qm.decimals,
    poolId,
    tokenIsCurrency0,
    tickSpacing: p.tickSpacing,
    supply,
    burned: 0n,
    burnTaxed: 0n,
    launchedAt: ts,
    launchedBlock: event.block.number,
    launchedTx: event.transaction.hash,
    configVersion: Number(configVersion),
    buyTaxRate: Number(tax.buyTaxRate),
    sellTaxRate: Number(tax.sellTaxRate),
    creatorShare: Number(tax.creatorAllocationShare),
    burnShare: Number(tax.burnAllocationShare),
    dividendShare: Number(tax.dividendAllocationShare),
    integratorShare: Number(tax.integratorAllocationShare),
    minimumDividendHolding: tax.minimumDividendHolding,
    protocolTaxShare: Number(policy.protocolFeeConfiguration.protocolTaxShare),
    minimumProtocolFeeRate: Number(policy.protocolFeeConfiguration.minimumProtocolFeeRate),
    maximumProtocolFeeRate: Number(policy.protocolFeeConfiguration.maximumProtocolFeeRate),
    protocolFeeRecipient: policy.protocolFeeConfiguration.protocolFeeRecipient,
    antiSnipeEnabled,
    antiSnipeStartRate: Number(policy.antiSnipeConfiguration.startTotalFeeRate),
    antiSnipeWindow: Number(policy.antiSnipeConfiguration.windowSeconds),
    launchTime: ts, // the hook records block.timestamp of the launch
    integrator: integratorFeeRecipient,
    dividend: tracker?.id ?? null,
    launchPriceWei: price,
    priceWei: price,
    marketCapWei: mcap,
    athMarketCapWei: mcap,
    marketCapEthWei: await toEth(context, quote, mcap),
    volumeWei: 0n,
    volumeEthWei: 0n,
    tradeCount: 0,
    buyCount: 0,
    sellCount: 0,
    holderCount: 0,
    feesWei: 0n,
    protocolFeesWei: 0n,
    creatorFeesWei: 0n,
    dividendFeesWei: 0n,
    integratorFeesWei: 0n,
    antiSnipeFeesWei: 0n,
    dividendRedirectedWei: 0n,
    creatorEarnedEthWei: 0n,
  })
  if (!pol) await refreshPolicy(context, ts)
})

ponder.on('LaunchFactory:Launched', async ({ event, context }) => {
  const { token, originalCreator, launchSupply, tickSpacing } = event.args
  const t = await context.db.find(schema.token, { id: token })
  if (!t) return
  const ts = Number(event.block.timestamp)
  const mcap = mcapOf(t.priceWei, launchSupply, t.burned)
  await context.db.update(schema.token, { id: token }).set({
    creatorOriginal: originalCreator,
    supply: launchSupply,
    tickSpacing: Number(tickSpacing),
    marketCapWei: mcap,
    athMarketCapWei: mcap,
    marketCapEthWei: await toEth(context, t.quote, mcap),
  })
  await addProtocol(context, { tokenCount: 1 })
  await bump(context, ts, { launched: 1 })
})

ponder.on('LaunchFactory:LaunchBuyExecuted', async ({ event, context }) => {
  const { token, fundingToken, amountIn, amountOut } = event.args
  if (!(await context.db.find(schema.token, { id: token }))) return
  await context.db
    .update(schema.token, { id: token })
    .set({ launchBuyFundingToken: fundingToken, launchBuyAmountIn: amountIn, launchBuyTokens: amountOut })
})

// ---------------------------------------------------------------------------
// Creator rights
// ---------------------------------------------------------------------------

ponder.on('LaunchFactory:CreatorRightsTransferProposed', async ({ event, context }) => {
  if (!(await context.db.find(schema.token, { id: event.args.token }))) return
  await context.db.update(schema.token, { id: event.args.token }).set({ pendingCreator: event.args.pendingCreator })
})

ponder.on('LaunchFactory:CreatorRightsTransferCancelled', async ({ event, context }) => {
  if (!(await context.db.find(schema.token, { id: event.args.token }))) return
  await context.db.update(schema.token, { id: event.args.token }).set({ pendingCreator: null })
})

ponder.on('LaunchFactory:CreatorRightsTransferred', async ({ event, context }) => {
  const { token, newCreator, newCreatorFeeRecipient } = event.args
  if (!(await context.db.find(schema.token, { id: token }))) return
  await context.db
    .update(schema.token, { id: token })
    .set({ creator: newCreator, creatorFeeRecipient: newCreatorFeeRecipient, pendingCreator: null })
})

ponder.on('LaunchFactory:CreatorFeeRecipientUpdated', async ({ event, context }) => {
  const { token, newCreatorFeeRecipient } = event.args
  if (!(await context.db.find(schema.token, { id: token }))) return
  await context.db.update(schema.token, { id: token }).set({ creatorFeeRecipient: newCreatorFeeRecipient })
})

// ---------------------------------------------------------------------------
// Token metadata
// ---------------------------------------------------------------------------

ponder.on('LaunchToken:ExtraMetadataUpdated', async ({ event, context }) => {
  const token = event.log.address
  // cleaned before the row is written, so token.metadata (built from these rows) is clean too
  const key = clean.metadataKey(event.args.metadataKey)
  const value = clean.metadataValue(event.args.metadataValue)
  await context.db.insert(schema.tokenMetadata).values({ token, key, value }).onConflictDoUpdate({ value })
  // genesis entries arrive before the token row; LaunchTaxConfigured picks them up
  if (await context.db.find(schema.token, { id: token })) {
    await context.db.update(schema.token, { id: token }).set({ metadata: await metadataJson(context, token) })
  }
})

ponder.on('LaunchToken:NameUpdated', async ({ event, context }) => {
  if (!(await context.db.find(schema.token, { id: event.log.address }))) return
  await context.db.update(schema.token, { id: event.log.address }).set({ name: clean.name(event.args.newName) })
})

ponder.on('LaunchToken:SymbolUpdated', async ({ event, context }) => {
  if (!(await context.db.find(schema.token, { id: event.log.address }))) return
  await context.db.update(schema.token, { id: event.log.address }).set({ symbol: clean.symbol(event.args.newSymbol) })
})

ponder.on('LaunchToken:ContractURIUpdated', async ({ event, context }) => {
  if (!(await context.db.find(schema.token, { id: event.log.address }))) return
  await context.db.update(schema.token, { id: event.log.address }).set({ contractURI: clean.uri(event.args.newContractURI) })
})

/** Emitted by one of our tokens (a factory child) during its launch: the only trusted source of tracker addresses. */
ponder.on('LaunchToken:DividendInitialized', async ({ event, context }) => {
  const tracker = event.args.dividendContract
  const token = event.log.address
  await context.db
    .insert(schema.dividend)
    .values({ id: tracker, token, totalShares: 0n, magnifiedPerShare: 0n, accruedWei: 0n, allocatedWei: 0n, paidWei: 0n, shareholders: 0 })
    .onConflictDoNothing()
  await context.db.insert(schema.protocolAccount).values({ id: tracker, token, kind: 'dividend' }).onConflictDoNothing()
  if (await context.db.find(schema.token, { id: token })) await context.db.update(schema.token, { id: token }).set({ dividend: tracker })
})

// ---------------------------------------------------------------------------
// Holders
// ---------------------------------------------------------------------------

ponder.on('LaunchToken:Transfer', async ({ event, context }) => {
  const { from, to, value: amount } = event.args
  const token = event.log.address
  const ts = Number(event.block.timestamp)
  const t = await context.db.find(schema.token, { id: token })
  let delta = 0
  for (const [account, change] of [[from, -amount], [to, amount]] as const) {
    if (lc(account) === zeroAddress) continue
    const excluded = await isExcluded(context, account)
    const before = await context.db.find(schema.holder, { token, account })
    const after = await context.db
      .insert(schema.holder)
      .values({ token, account, balance: change, excluded, updatedAt: ts })
      .onConflictDoUpdate((h) => ({ balance: h.balance + change, excluded, updatedAt: ts }))
    if (excluded) continue
    const was = (before?.balance ?? 0n) > 0n
    const is = after.balance > 0n
    if (was !== is) delta += is ? 1 : -1
  }
  if (!t) return // genesis mint to the hook, before the token row
  // transfers to 0x0 / 0x…dEaD burn supply too
  const burn = lc(to) === zeroAddress || lc(to) === DEAD ? amount : 0n
  if (!delta && !burn) return
  await context.db.update(schema.token, { id: token }).set((r) => ({
    holderCount: r.holderCount + delta,
    burned: r.burned + burn,
    marketCapWei: mcapOf(r.priceWei, r.supply, r.burned + burn),
  }))
  if (burn) await addProtocol(context, { burnedTokens: burn })
})

// ---------------------------------------------------------------------------
// Swaps
// ---------------------------------------------------------------------------

const abs = (x: bigint) => (x < 0n ? -x : x)

/** Inserts the trade with the pool's own amounts; the hook's Trade log right after completes it. */
ponder.on('PoolManager:Swap', async ({ event, context }) => {
  const a = event.args
  const p = await context.db.find(schema.pool, { id: a.id })
  if (!p || !p.token) return
  const t = await context.db.find(schema.token, { id: p.token })
  if (!t) return
  // amounts are the swapper's deltas: negative = paid into the pool
  const quoteDelta = t.tokenIsCurrency0 ? a.amount1 : a.amount0
  const tokenDelta = t.tokenIsCurrency0 ? a.amount0 : a.amount1
  const isBuy = quoteDelta < 0n
  const id = `${event.transaction.hash}-${event.log.logIndex}`
  await context.db.insert(schema.trade).values({
    id,
    token: t.id,
    poolId: a.id,
    trader: event.transaction.from,
    executor: a.sender,
    isBuy,
    quoteAmount: abs(quoteDelta),
    tokenAmount: abs(tokenDelta),
    ethValue: 0n,
    feeWei: 0n,
    burnAmount: 0n,
    comment: `0x${'0'.repeat(64)}`,
    priceWei: launchPoolPrice(a.sqrtPriceX96, !t.tokenIsCurrency0),
    settled: false,
    timestamp: Number(event.block.timestamp),
    block: event.block.number,
    tx: event.transaction.hash,
    logIndex: event.log.logIndex,
  })
  await context.db.update(schema.pool, { id: a.id }).set({ sqrtPriceX96: a.sqrtPriceX96, tick: Number(a.tick), lastTradeId: id })
})

/** The pool's latest trade, when it belongs to this transaction. */
async function currentTrade(context: Context, poolId: Hex, tx: Hex) {
  const p = await context.db.find(schema.pool, { id: poolId })
  if (!p?.lastTradeId) return null
  const tr = await context.db.find(schema.trade, { id: p.lastTradeId })
  return tr && tr.tx === lc(tx) ? tr : null
}

ponder.on('LaunchHook:Trade', async ({ event, context }) => {
  const { poolId, executor, quoteFeeAmount: fee, comment } = event.args
  const tr = await currentTrade(context, poolId, event.transaction.hash)
  if (!tr || tr.settled) return
  const t = await context.db.find(schema.token, { id: tr.token })
  if (!t) return
  const ts = tr.timestamp
  // the quote tax always comes on top of what the pool saw: a buyer pays more, a seller receives less
  const quoteAmount = tr.isBuy ? tr.quoteAmount + fee : tr.quoteAmount > fee ? tr.quoteAmount - fee : 0n
  const [ethValue, feeEth] = await Promise.all([toEth(context, t.quote, quoteAmount), toEth(context, t.quote, fee)])
  await context.db.update(schema.trade, { id: tr.id }).set({ executor, quoteAmount, feeWei: fee, ethValue, comment, settled: true })

  const price = tr.priceWei
  const mcap = mcapOf(price, t.supply, t.burned)
  const mcapEth = await toEth(context, t.quote, mcap)
  await context.db.update(schema.token, { id: t.id }).set((r) => ({
    priceWei: price,
    marketCapWei: mcap,
    athMarketCapWei: mcap > r.athMarketCapWei ? mcap : r.athMarketCapWei,
    marketCapEthWei: mcapEth,
    volumeWei: r.volumeWei + quoteAmount,
    volumeEthWei: r.volumeEthWei + ethValue,
    tradeCount: r.tradeCount + 1,
    buyCount: r.buyCount + (tr.isBuy ? 1 : 0),
    sellCount: r.sellCount + (tr.isBuy ? 0 : 1),
    lastTradeAt: ts,
    feesWei: r.feesWei + fee,
  }))
  await upsertCandle(context, t.id, ts, t.priceWei, price, quoteAmount, ethValue)
  await addProtocol(context, { volumeWei: ethValue, feesWei: feeEth, tradeCount: 1 })
  await bump(context, ts, {
    volumeWei: ethValue,
    buyVolumeWei: tr.isBuy ? ethValue : 0n,
    sellVolumeWei: tr.isBuy ? 0n : ethValue,
    feesWei: feeEth,
    trades: 1,
    buys: tr.isBuy ? 1 : 0,
    sells: tr.isBuy ? 0 : 1,
  })
  await recordTrader(context, tr.trader, ts, ethValue)
  await recordPosition(context, t.id, tr.trader, tr.isBuy, quoteAmount, tr.tokenAmount, ts)
})

ponder.on('LaunchHook:BurnTaxCredited', async ({ event, context }) => {
  const { poolId, token, amount } = event.args
  const t = await context.db.find(schema.token, { id: token })
  if (!t) return
  await context.db.update(schema.token, { id: token }).set((r) => ({
    burned: r.burned + amount,
    burnTaxed: r.burnTaxed + amount,
    marketCapWei: mcapOf(r.priceWei, r.supply, r.burned + amount),
  }))
  await addProtocol(context, { burnedTokens: amount })
  const tr = await currentTrade(context, poolId, event.transaction.hash)
  if (!tr) return
  await context.db.update(schema.trade, { id: tr.id }).set((r) => ({
    burnAmount: r.burnAmount + amount,
    tokenAmount: tr.isBuy ? (r.tokenAmount > amount ? r.tokenAmount - amount : 0n) : r.tokenAmount + amount,
  }))
  if (!(await isExcluded(context, tr.trader))) await burnIntoPosition(context, tr.token, tr.trader, tr.isBuy, amount)
})

// ---------------------------------------------------------------------------
// Tax credits (quote currency)
// ---------------------------------------------------------------------------

type Bucket = 'protocol' | 'antiSnipe' | 'creator' | 'dividend' | 'redirected' | 'integrator'

type CreditEvent = {
  args: { poolId: Hex; recipient?: Address; dividend?: Address; currency: Address; amount: bigint }
  block: { timestamp: bigint; number: bigint }
  transaction: { hash: Hex; from: Address; input: Hex }
  log: { logIndex: number }
}

/** A protocol fee credited in a transaction that carries builder codes: one builder_tx row, with the trade's volume. */
async function recordBuilderFee(context: Context, event: CreditEvent, token: Address, feeEth: bigint) {
  const codes = readBuilderCodes(event.transaction.input)
  if (!codes.length) return
  const tr = await currentTrade(context, event.args.poolId, event.transaction.hash)
  await context.db
    .insert(schema.builderTx)
    .values({
      id: `${event.transaction.hash}-${event.log.logIndex}`,
      codes: codes.slice(0, 4).join(','),
      code: codes[0]!,
      kind: 'trade',
      token,
      sender: event.transaction.from,
      currency: event.args.currency,
      feeWei: event.args.amount,
      feeEthWei: feeEth,
      volumeWei: tr?.quoteAmount ?? 0n,
      volumeEthWei: tr?.ethValue ?? 0n,
      tradeId: tr?.id ?? null,
      timestamp: Number(event.block.timestamp),
      block: event.block.number,
      tx: event.transaction.hash,
    })
    .onConflictDoNothing()
}

async function onCredit(context: Context, event: CreditEvent, kind: Bucket) {
  const { poolId, currency, amount } = event.args
  const recipient = (event.args.recipient ?? event.args.dividend)!
  const p = await context.db.find(schema.pool, { id: poolId })
  if (!p?.token) return
  const t = await context.db.find(schema.token, { id: p.token })
  if (!t) return
  const ts = Number(event.block.timestamp)
  const eth = await toEth(context, currency, amount)
  const creator = kind === 'creator' ? amount : 0n
  await context.db
    .insert(schema.escrowCredit)
    .values({ recipient, currency, token: t.id, creditedWei: amount, claimedWei: 0n, creatorWei: creator })
    .onConflictDoUpdate((r) => ({ creditedWei: r.creditedWei + amount, creatorWei: r.creatorWei + creator }))

  if (kind === 'protocol' || kind === 'redirected') {
    await context.db.update(schema.token, { id: t.id }).set((r) => ({
      protocolFeesWei: r.protocolFeesWei + amount,
      dividendRedirectedWei: r.dividendRedirectedWei + (kind === 'redirected' ? amount : 0n),
    }))
    await addProtocol(context, { protocolFeesWei: eth })
    await bump(context, ts, { protocolFeesWei: eth })
    // only the protocol's own share counts for builders: not redirected dividend shares, not the anti-snipe surcharge
    if (kind === 'protocol') await recordBuilderFee(context, event, t.id, eth)
  } else if (kind === 'antiSnipe') {
    await context.db.update(schema.token, { id: t.id }).set((r) => ({ antiSnipeFeesWei: r.antiSnipeFeesWei + amount }))
    await addProtocol(context, { antiSnipeFeesWei: eth })
    await bump(context, ts, { antiSnipeFeesWei: eth })
  } else if (kind === 'creator') {
    await context.db.update(schema.token, { id: t.id }).set((r) => ({
      creatorFeesWei: r.creatorFeesWei + amount,
      creatorEarnedEthWei: r.creatorEarnedEthWei + eth,
    }))
    await addProtocol(context, { creatorFeesWei: eth })
    await bump(context, ts, { creatorFeesWei: eth })
    const [slot] = await context.db.sql
      .select()
      .from(schema.feeSlot)
      .where(and(eq(schema.feeSlot.poolId, poolId), eq(schema.feeSlot.recipient, lc(recipient))))
      .limit(1)
    if (slot) {
      await context.db.update(schema.feeSlot, { poolId, index: slot.index }).set((r) => ({ earnedWei: r.earnedWei + amount }))
    }
  } else if (kind === 'dividend') {
    await context.db.update(schema.token, { id: t.id }).set((r) => ({ dividendFeesWei: r.dividendFeesWei + amount }))
    await addProtocol(context, { dividendFeesWei: eth })
    await bump(context, ts, { dividendFeesWei: eth })
  } else {
    await context.db.update(schema.token, { id: t.id }).set((r) => ({ integratorFeesWei: r.integratorFeesWei + amount }))
    await addProtocol(context, { integratorFeesWei: eth })
    await bump(context, ts, { integratorFeesWei: eth })
  }
}

ponder.on('LaunchHook:ProtocolFeeCredited', ({ event, context }) => onCredit(context, event, 'protocol'))
ponder.on('LaunchHook:AntiSnipeFeeCredited', ({ event, context }) => onCredit(context, event, 'antiSnipe'))
ponder.on('LaunchHook:CreatorTaxCredited', ({ event, context }) => onCredit(context, event, 'creator'))
ponder.on('LaunchHook:DividendTaxCredited', ({ event, context }) => onCredit(context, event, 'dividend'))
ponder.on('LaunchHook:DividendTaxRedirected', ({ event, context }) => onCredit(context, event, 'redirected'))
ponder.on('LaunchHook:IntegratorTaxCredited', ({ event, context }) => onCredit(context, event, 'integrator'))

// ---------------------------------------------------------------------------
// Fee escrow balances
// ---------------------------------------------------------------------------

ponder.on('FeeEscrow:Credited', async ({ event, context }) => {
  const { recipient, currency, amount } = event.args
  if (lc(recipient) === DEAD) return // the burn allocation: nobody redeems it
  await context.db
    .insert(schema.escrowBalance)
    .values({ recipient, currency, owedWei: amount, creditedWei: amount, claimedWei: 0n })
    .onConflictDoUpdate((r) => ({ owedWei: r.owedWei + amount, creditedWei: r.creditedWei + amount }))
})

ponder.on('FeeEscrow:Claimed', async ({ event, context }) => {
  const { recipient, currency, amount } = event.args
  const ts = Number(event.block.timestamp)
  await context.db
    .insert(schema.escrowBalance)
    .values({ recipient, currency, owedWei: 0n, creditedWei: 0n, claimedWei: amount, lastClaimAt: ts })
    .onConflictDoUpdate((r) => ({ owedWei: 0n, claimedWei: r.claimedWei + amount, lastClaimAt: ts }))
  // the whole balance in the currency was paid: every launch's open part of it is settled
  const open = await context.db.sql
    .select()
    .from(schema.escrowCredit)
    .where(
      and(
        eq(schema.escrowCredit.recipient, lc(recipient)),
        eq(schema.escrowCredit.currency, lc(currency)),
        gt(schema.escrowCredit.creditedWei, schema.escrowCredit.claimedWei),
      ),
    )
  for (const row of open) {
    await context.db
      .update(schema.escrowCredit, { recipient: row.recipient, currency: row.currency, token: row.token })
      .set({ claimedWei: row.creditedWei, lastClaimAt: ts })
  }
  const eth = await toEth(context, currency, amount)
  await addProtocol(context, { claimedWei: eth })
  await bump(context, ts, { claimedWei: eth })
})

// ---------------------------------------------------------------------------
// Announcements
// ---------------------------------------------------------------------------

ponder.on('AnnouncementRegistry:AnnouncementPosted', async ({ event, context }) => {
  const { token, creator, announcementId, description, announcementURI } = event.args
  // keyed by (token, id) like the registry itself: an id used by one token never blocks another's
  await context.db
    .insert(schema.announcement)
    .values({
      id: announcementId,
      token,
      creator,
      description: clean.description(description),
      uri: clean.uri(announcementURI),
      timestamp: Number(event.block.timestamp),
      tx: event.transaction.hash,
    })
    .onConflictDoNothing()
})

// ---------------------------------------------------------------------------
// Dividends (only trackers recorded by LaunchToken:DividendInitialized; see ponder.config.ts)
// ---------------------------------------------------------------------------

async function trackerOf(context: Context, address: Address) {
  return context.db.find(schema.dividend, { id: address })
}

type HolderPatch = Partial<{ share: bigint; rewardDebt: bigint; pending: bigint; withdrawnWei: bigint; receiver: Address; excluded: boolean }>

async function upsertDividendHolder(context: Context, dividend: Address, token: Address, holder: Address, set: HolderPatch, addWithdrawn = 0n) {
  return context.db
    .insert(schema.dividendHolder)
    .values({ dividend, holder, token, share: 0n, rewardDebt: 0n, pending: 0n, withdrawnWei: addWithdrawn, excluded: false, ...set })
    .onConflictDoUpdate((r) => ({ ...set, withdrawnWei: r.withdrawnWei + addWithdrawn }))
}

ponder.on('Dividend:DividendShareChanged', async ({ event, context }) => {
  const dv = await trackerOf(context, event.log.address)
  if (!dv) return
  const { holder, share, totalShares } = event.args
  const before = await context.db.find(schema.dividendHolder, { dividend: dv.id, holder })
  await upsertDividendHolder(context, dv.id, dv.token, holder, { share })
  const was = (before?.share ?? 0n) > 0n
  const delta = was === share > 0n ? 0 : share > 0n ? 1 : -1
  await context.db.update(schema.dividend, { id: dv.id }).set((r) => ({ totalShares, shareholders: r.shareholders + delta }))
})

ponder.on('Dividend:DividendRewardDebtChanged', async ({ event, context }) => {
  const dv = await trackerOf(context, event.log.address)
  if (!dv) return
  await upsertDividendHolder(context, dv.id, dv.token, event.args.holder, { rewardDebt: event.args.rewardDebt })
})

ponder.on('Dividend:DividendPendingBalanceChanged', async ({ event, context }) => {
  const dv = await trackerOf(context, event.log.address)
  if (!dv) return
  await upsertDividendHolder(context, dv.id, dv.token, event.args.holder, { pending: event.args.pendingBalance })
})

ponder.on('Dividend:DividendsAllocated', async ({ event, context }) => {
  const dv = await trackerOf(context, event.log.address)
  if (!dv) return
  await context.db
    .update(schema.dividend, { id: dv.id })
    .set((r) => ({ allocatedWei: r.allocatedWei + event.args.amount, magnifiedPerShare: event.args.magnifiedDividendPerShare }))
})

ponder.on('Dividend:DividendFeeAccrued', async ({ event, context }) => {
  const dv = await trackerOf(context, event.log.address)
  if (!dv) return
  await context.db.update(schema.dividend, { id: dv.id }).set({ accruedWei: event.args.totalAccrued })
})

ponder.on('Dividend:DividendPaid', async ({ event, context }) => {
  const dv = await trackerOf(context, event.log.address)
  if (!dv) return
  const { holder, amount } = event.args
  await upsertDividendHolder(context, dv.id, dv.token, holder, {}, amount)
  await context.db.update(schema.dividend, { id: dv.id }).set((r) => ({ paidWei: r.paidWei + amount }))
  const t = await context.db.find(schema.token, { id: dv.token })
  if (t) await addProtocol(context, { dividendsPaidWei: await toEth(context, t.quote, amount) })
})

ponder.on('Dividend:DividendReceiverSet', async ({ event, context }) => {
  const dv = await trackerOf(context, event.log.address)
  if (!dv) return
  await upsertDividendHolder(context, dv.id, dv.token, event.args.holder, { receiver: event.args.receiver })
})

ponder.on('Dividend:DividendAddressExcluded', async ({ event, context }) => {
  const dv = await trackerOf(context, event.log.address)
  if (!dv) return
  await upsertDividendHolder(context, dv.id, dv.token, event.args.holder, { excluded: true })
})

ponder.on('Dividend:DividendAddressUnexcluded', async ({ event, context }) => {
  const dv = await trackerOf(context, event.log.address)
  if (!dv) return
  await upsertDividendHolder(context, dv.id, dv.token, event.args.holder, { excluded: false })
})
