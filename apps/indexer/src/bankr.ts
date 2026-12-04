// Launches on Bankr's contracts (Base): the same tables as our own launchpad's handlers (src/index.ts), so the API and
// the site read both alike. On a chain without Bankr in its deployment every address here is 0x0 and nothing arrives.
//
//   BankrFactory:TokenLaunched   every launch on every Bankr launchpad; only ours (bankrLaunchpadId) becomes a token row,
//                                with its terms read from the chain at that block (Bankr's SDK, `launchInfo`)
//   BankrFactory:LaunchResolved  the coin's own contracts (holder rewards, vesting escrow) and its first buy
//   BankrToken:Transfer          holders, burns, wraps into Inco's vault (shared with our own tokens)
//   BankrLedger:SwapFee          one per swap in any Bankr pool; ours become trades, with the amounts of the
//                                PoolManager's Swap in the same transaction (src/receipt.ts)
//
// How a fee splits (Bankr's ledger, per swap): `bankr` (Bankr's cut), `holders` (the coin's holders: Bankr's half plus
// any creator holder share, which our launchpad sets to zero), `referral`, and the `remainder` the launchpad's payees
// and the creator share. Our payee takes PLATFORM_SHARE_BPS of the remainder at the trading rate and
// PLATFORM_DECAY_SHARE_BPS of the part above it while the anti-snipe fee decays (src/bankr.ts of the SDK); the token
// row books the first as protocolFeesWei, the second as antiSnipeFeesWei, Bankr's cut as integratorFeesWei, the
// holders' share as dividendFeesWei and the rest as creatorFeesWei.
import { ponder, type Context } from 'ponder:registry'
import schema from 'ponder:schema'
import { decodeEventLog, erc20Abi, zeroAddress, type Address, type Hex } from 'viem'
import { createLaunchClient } from '@bankr/launch-sdk'
import { PLATFORM_DECAY_SHARE_BPS, PLATFORM_SHARE_BPS, bankrLedgerEventsAbi, bankrTokenEventsAbi, launchPoolPrice } from '@rdctd/sdk'
import {
  DEAD,
  abs,
  addProtocol,
  applyTransfer,
  bump,
  dep,
  lc,
  mcapOf,
  quoteMeta,
  receiptLogs,
  recordPosition,
  recordTrader,
  toEth,
  upsertCandle,
} from './index'
import { findInitialize, findSwapNear, traderOf, type ReceiptLog } from './receipt'
import { clean } from './text'

/** The contracts' rate scale (PERCENTAGE_SCALE: 1e8 = 100%); Bankr's pips are 1e6 = 100%. */
const PIPS_TO_RATE = 100
const PERCENT = 100_000_000
const BANKR_TICK_SPACING = 200

/** A coin's fee schedules as Bankr froze them, read at the launch block. Null when the read fails (then the row
 *  carries no tax figures, and the trades still index). */
async function termsOf(context: Context, token: Address) {
  try {
    const client = createLaunchClient({ chain: 'base', publicClient: context.client as never })
    const info = await client.launchInfo(token)
    if (!info) return null
    return {
      buy: info.fees.buy,
      sell: info.fees.sell,
      tradingStart: Number(info.tradingStart ?? 0),
      feeRecipient: (info.feeRecipients[0]?.recipient ?? null) as Address | null,
    }
  } catch (e) {
    console.warn(`bankr terms of ${token}: ${(e as Error).message.split('\n')[0]}`)
    return null
  }
}

ponder.on('BankrFactory:TokenLaunched', async ({ event, context }) => {
  const { token, launcher, quote, poolId, metadataUri, launchpadId } = event.args
  const d = dep(context)
  if (d.bankrLaunchpadId === 0 || Number(launchpadId) !== d.bankrLaunchpadId) return
  const ts = Number(event.block.timestamp)
  const logs = await receiptLogs(context, event.transaction.hash)
  const init = findInitialize(logs, d.poolManager, poolId)
  if (!init) {
    console.warn(`bankr launch ${token}: no Initialize of pool ${poolId} in ${event.transaction.hash}`)
    return
  }
  const read = (functionName: 'name' | 'symbol' | 'totalSupply') =>
    context.client.readContract({ abi: erc20Abi, address: token, functionName })
  const [name, symbol, supply, terms, q] = await Promise.all([
    read('name'),
    read('symbol'),
    read('totalSupply'),
    termsOf(context, token),
    quoteMeta(context, quote),
  ])
  const tokenIsCurrency0 = lc(init.currency0) === lc(token)
  const price = launchPoolPrice(init.sqrtPriceX96, !tokenIsCurrency0)
  const mcap = mcapOf(price, supply as bigint, 0n)
  const buy = terms?.buy
  const sell = terms?.sell
  const recipient = terms?.feeRecipient ?? launcher

  await context.db
    .insert(schema.pool)
    .values({
      id: poolId,
      currency0: init.currency0,
      currency1: init.currency1,
      tickSpacing: init.tickSpacing,
      initialSqrtPriceX96: init.sqrtPriceX96,
      sqrtPriceX96: init.sqrtPriceX96,
      tick: init.tick,
      token,
      originalCreator: launcher,
      creatorFeeRecipient: recipient,
      seeded: 0n,
    })
    .onConflictDoNothing()

  await context.db
    .insert(schema.token)
    .values({
      id: token,
      // a launcher's own text: cleaned like every name the site shows (src/text.ts)
      name: clean.name(String(name)),
      symbol: clean.symbol(String(symbol)),
      contractURI: metadataUri,
      metadata: '{}',
      metadataEditable: false,
      creatorOriginal: launcher,
      launcher,
      creator: launcher,
      creatorFeeRecipient: recipient,
      quote,
      quoteSymbol: q.symbol,
      quoteDecimals: q.decimals,
      poolId,
      tokenIsCurrency0,
      tickSpacing: init.tickSpacing || BANKR_TICK_SPACING,
      supply: supply as bigint,
      burned: 0n,
      burnTaxed: 0n,
      launchedAt: ts,
      launchedBlock: event.block.number,
      launchedTx: event.transaction.hash,
      configVersion: 0,
      buyTaxRate: (buy?.steadyPips ?? 0) * PIPS_TO_RATE,
      sellTaxRate: (sell?.steadyPips ?? 0) * PIPS_TO_RATE,
      // the creator side, before what the creator chose for auto-LP and buyback (not tracked yet)
      creatorShare: PERCENT,
      burnShare: 0,
      dividendShare: 0,
      integratorShare: 0,
      minimumDividendHolding: 0n,
      protocolTaxShare: PLATFORM_SHARE_BPS * 10_000,
      minimumProtocolFeeRate: 0,
      maximumProtocolFeeRate: 0,
      protocolFeeRecipient: d.treasury,
      antiSnipeEnabled: !!buy && buy.startPips > buy.steadyPips,
      antiSnipeStartRate: (buy?.startPips ?? 0) * PIPS_TO_RATE,
      antiSnipeWindow: buy?.decaySecs ?? 0,
      launchTime: terms?.tradingStart || ts,
      integrator: zeroAddress,
      launchPriceWei: price,
      priceWei: price,
      marketCapWei: mcap,
      athMarketCapWei: mcap,
      marketCapEthWei: await toEth(context, ts, quote, mcap),
      shieldedSupply: 0n,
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
    .onConflictDoNothing()

  // the quote asset, for the site's lists (Bankr prices WETH and USDC itself; nothing to register)
  await context.db
    .insert(schema.quoteAsset)
    .values({ id: quote, symbol: q.symbol, decimals: q.decimals, registered: true, startTickToken0Frame: 0, revision: 0n, updatedAt: ts })
    .onConflictDoNothing()
  // contracts that hold the coin without being holders: the PoolManager, Bankr's hook and ledger, our routers
  for (const id of [d.poolManager, d.hook, d.bankrLedger, d.bankrFactory, d.swapRouter, d.shieldRouter]) {
    if (id !== zeroAddress) await context.db.insert(schema.protocolAccount).values({ id, token: null, kind: 'bankr' }).onConflictDoNothing()
  }
  await addProtocol(context, { tokenCount: 1 })
  await bump(context, ts, { launched: 1 })

  // The launch transaction moved the coin and ran the creator's first buy before announcing the launch: those logs
  // came first and found no row. They are taken again now, in order, from the same receipt.
  const base = { block: event.block, transaction: event.transaction }
  for (const log of logs) {
    if (log.logIndex >= event.log.logIndex) break
    if (lc(log.address) === lc(token)) {
      const e = decoded(bankrTokenEventsAbi, log)
      if (e?.eventName === 'Transfer') {
        const args = e.args as { from: Address; to: Address; value: bigint }
        await applyTransfer(context, { ...base, args, log: { logIndex: log.logIndex, address: token } }, token, { id: token })
      }
    } else if (lc(log.address) === d.bankrLedger) {
      const e = decoded(bankrLedgerEventsAbi, log)
      if (e?.eventName === 'SwapFee' && lc((e.args as { poolId: Hex }).poolId) === lc(poolId)) {
        await onSwapFee(context, { ...base, args: e.args as SwapFeeArgs, log: { logIndex: log.logIndex } })
      }
    }
  }
})

function decoded(abi: typeof bankrTokenEventsAbi | typeof bankrLedgerEventsAbi, log: ReceiptLog) {
  try {
    return decodeEventLog({ abi, data: log.data, topics: log.topics as [Hex, ...Hex[]] })
  } catch {
    return null
  }
}

ponder.on('BankrFactory:LaunchResolved', async ({ event, context }) => {
  const { token, distributor, vestingEscrow, devBuyOut } = event.args
  if (!(await context.db.find(schema.token, { id: token }))) return
  for (const [id, kind] of [[distributor, 'rewards'], [vestingEscrow, 'vesting']] as const) {
    if (lc(id) !== zeroAddress) await context.db.insert(schema.protocolAccount).values({ id, token, kind }).onConflictDoNothing()
  }
  if (devBuyOut > 0n) await context.db.update(schema.token, { id: token }).set({ launchBuyTokens: devBuyOut })
})

ponder.on('BankrToken:Transfer', async ({ event, context }) => {
  const token = event.log.address
  // every Bankr coin's transfers arrive; only ours are kept (the mint in the launch transaction comes before the row
  // and goes to Bankr's contracts, never to a holder)
  const t = await context.db.find(schema.token, { id: token })
  if (!t) return
  await applyTransfer(context, event, token, t)
})

ponder.on('BankrToken:MetadataUriSet', async ({ event, context }) => {
  const token = event.log.address
  if (!(await context.db.find(schema.token, { id: token }))) return
  await context.db.update(schema.token, { id: token }).set({ contractURI: event.args.newUri })
})

type SwapFeeArgs = {
  poolId: Hex
  sender: Address
  feePips: number
  fee: bigint
  bankr: bigint
  holders: bigint
  referrer: Address
  referral: bigint
  remainder: bigint
}
type SwapFeeEvent = {
  args: SwapFeeArgs
  log: { logIndex: number }
  block: { timestamp: bigint; number: bigint }
  transaction: { hash: Hex; from: Address }
}

ponder.on('BankrLedger:SwapFee', async ({ event, context }) => onSwapFee(context, event))

/** One swap in one of our pools: the trade row, the token's market figures and every fee bucket. */
async function onSwapFee(context: Context, event: SwapFeeEvent) {
  const { poolId, sender, feePips, fee, bankr, holders, referral, remainder } = event.args
  const p = await context.db.find(schema.pool, { id: poolId })
  if (!p?.token) return
  const t = await context.db.find(schema.token, { id: p.token })
  if (!t) return
  const d = dep(context)
  const logs = await receiptLogs(context, event.transaction.hash)
  const swap = findSwapNear(logs, d.poolManager, poolId, event.log.logIndex)
  if (!swap) {
    console.warn(`bankr fee in ${event.transaction.hash}: no Swap of pool ${poolId}`)
    return
  }
  const ts = Number(event.block.timestamp)
  const quoteDelta = t.tokenIsCurrency0 ? swap.amount1 : swap.amount0
  const tokenDelta = t.tokenIsCurrency0 ? swap.amount0 : swap.amount1
  const isBuy = quoteDelta < 0n
  const pooled = abs(quoteDelta)
  // the fee is taken in the quote on top of what the pool saw: a buyer pays more, a seller receives less
  const quoteAmount = isBuy ? pooled + fee : pooled > fee ? pooled - fee : 0n
  const tokenAmount = abs(tokenDelta)
  const price = launchPoolPrice(swap.sqrtPriceX96, !t.tokenIsCurrency0)
  const trader = traderOf(logs, {
    token: t.id,
    poolManager: d.poolManager,
    poolId,
    isBuy,
    swapLogIndex: swap.logIndex,
    shieldRouter: d.shieldRouter,
    ignore: [d.hook, d.bankrLedger, DEAD],
    fallback: event.transaction.from,
  })

  // the platform's part of the remainder: its share at the trading rate, its decay share of what is above it
  const steady = BigInt(isBuy ? t.buyTaxRate : t.sellTaxRate) / BigInt(PIPS_TO_RATE)
  const pips = BigInt(feePips)
  const surplus = pips > steady && pips > 0n ? (remainder * (pips - steady)) / pips : 0n
  const platformSteady = ((remainder - surplus) * BigInt(PLATFORM_SHARE_BPS)) / 10_000n
  const platformDecay = (surplus * BigInt(PLATFORM_DECAY_SHARE_BPS)) / 10_000n
  const creator = remainder - platformSteady - platformDecay

  const eth = (amount: bigint) => toEth(context, ts, t.quote, amount)
  const [ethValue, feeEth, platformEth, decayEth, creatorEth, holdersEth, bankrEth] = await Promise.all(
    [quoteAmount, fee, platformSteady, platformDecay, creator, holders, bankr].map(eth),
  )
  const id = `${event.transaction.hash}-${swap.logIndex}`
  await context.db
    .insert(schema.trade)
    .values({
      id,
      token: t.id,
      poolId,
      trader,
      executor: sender,
      isBuy,
      quoteAmount,
      tokenAmount,
      ethValue,
      feeWei: fee,
      burnAmount: 0n,
      comment: `0x${'00'.repeat(32)}` as Hex,
      priceWei: price,
      timestamp: ts,
      block: event.block.number,
      tx: event.transaction.hash,
      logIndex: swap.logIndex,
    })
    .onConflictDoNothing()
  await context.db.update(schema.pool, { id: poolId }).set({ sqrtPriceX96: swap.sqrtPriceX96, tick: swap.tick, lastTradeId: id })

  const mcap = mcapOf(price, t.supply, t.burned)
  const mcapEth = await eth(mcap)
  await context.db.update(schema.token, { id: t.id }).set((r) => ({
    priceWei: price,
    marketCapWei: mcap,
    athMarketCapWei: mcap > r.athMarketCapWei ? mcap : r.athMarketCapWei,
    marketCapEthWei: mcapEth,
    volumeWei: r.volumeWei + quoteAmount,
    volumeEthWei: r.volumeEthWei + ethValue,
    tradeCount: r.tradeCount + 1,
    buyCount: r.buyCount + (isBuy ? 1 : 0),
    sellCount: r.sellCount + (isBuy ? 0 : 1),
    lastTradeAt: ts,
    feesWei: r.feesWei + fee,
    protocolFeesWei: r.protocolFeesWei + platformSteady,
    antiSnipeFeesWei: r.antiSnipeFeesWei + platformDecay,
    creatorFeesWei: r.creatorFeesWei + creator,
    creatorEarnedEthWei: r.creatorEarnedEthWei + creatorEth,
    dividendFeesWei: r.dividendFeesWei + holders,
    integratorFeesWei: r.integratorFeesWei + bankr + referral,
  }))
  await upsertCandle(context, t.id, ts, t.priceWei, price, quoteAmount, ethValue)
  await addProtocol(context, {
    volumeWei: ethValue,
    feesWei: feeEth,
    tradeCount: 1,
    protocolFeesWei: platformEth,
    antiSnipeFeesWei: decayEth,
    creatorFeesWei: creatorEth,
    dividendFeesWei: holdersEth,
    integratorFeesWei: bankrEth,
  })
  await bump(context, ts, {
    volumeWei: ethValue,
    buyVolumeWei: isBuy ? ethValue : 0n,
    sellVolumeWei: isBuy ? 0n : ethValue,
    feesWei: feeEth,
    protocolFeesWei: platformEth,
    antiSnipeFeesWei: decayEth,
    creatorFeesWei: creatorEth,
    dividendFeesWei: holdersEth,
    integratorFeesWei: bankrEth,
    trades: 1,
    buys: isBuy ? 1 : 0,
    sells: isBuy ? 0 : 1,
  })
  await recordTrader(context, trader, ts, ethValue)
  await recordPosition(context, t.id, trader, isBuy, quoteAmount, tokenAmount, ts)
}
