import { index, onchainTable, primaryKey, relations } from 'ponder'

// Amounts called *Wei are in the token's quote asset (raw units) unless the name says Eth (ETH equivalents: ETH and
// WETH 1:1, USDC at Chainlink's ETH/USD, a launch used as a quote at its own pool price, anything else 0 until it has
// a price source). Rates are the contracts' own
// PERCENTAGE_SCALE (1e8 = 100%).

/** Every Uniswap v4 pool of a launch. Created at the hook's PoolRegistered (from the PoolManager's Initialize in the
 *  same transaction, src/receipt.ts), before the token is known. */
export const pool = onchainTable('pool', (t) => ({
  id: t.hex().primaryKey(), // PoolId
  currency0: t.hex().notNull(),
  currency1: t.hex().notNull(),
  tickSpacing: t.integer().notNull(),
  initialSqrtPriceX96: t.bigint().notNull(),
  sqrtPriceX96: t.bigint().notNull(),
  tick: t.integer().notNull(),
  /** Set by the launch (LaunchTaxConfigured); null for a pool nobody registered. */
  token: t.hex(),
  originalCreator: t.hex(),
  creatorFeeRecipient: t.hex(),
  seeded: t.bigint().notNull(),
  /** The trade row of the latest swap, which the BurnTaxCredited of the same swap corrects. */
  lastTradeId: t.text(),
}))

export const token = onchainTable(
  'token',
  (t) => ({
    id: t.hex().primaryKey(),
    name: t.text().notNull(),
    symbol: t.text().notNull(),
    contractURI: t.text().notNull(),
    /** Extra onchain key/values (JSON object, string → string). */
    metadata: t.text().notNull(),
    metadataEditable: t.boolean().notNull(),
    /** The first holder of the creator rights (the factory's `originalCreator`: the launch's `creator`, which is not
     *  the sender when the rights were given away at launch), who holds them now, and a proposed new creator. */
    creatorOriginal: t.hex().notNull(),
    /** The address that sent the launch transaction (a bundler, for a launch from a smart account). */
    launcher: t.hex().notNull(),
    creator: t.hex().notNull(),
    pendingCreator: t.hex(),
    creatorFeeRecipient: t.hex().notNull(),
    quote: t.hex().notNull(), // 0x0 = ETH
    quoteSymbol: t.text().notNull(),
    quoteDecimals: t.integer().notNull(),
    poolId: t.hex().notNull(),
    tokenIsCurrency0: t.boolean().notNull(),
    tickSpacing: t.integer().notNull(),
    supply: t.bigint().notNull(),
    /** Burned: the burn allocation of the tax (`burnTaxed`) plus transfers to 0x0 / 0x…dEaD. */
    burned: t.bigint().notNull(),
    burnTaxed: t.bigint().notNull(),
    launchedAt: t.integer().notNull(),
    launchedBlock: t.bigint().notNull(),
    launchedTx: t.hex().notNull(),
    configVersion: t.integer().notNull(),
    // tax configuration, frozen at launch
    buyTaxRate: t.integer().notNull(),
    sellTaxRate: t.integer().notNull(),
    creatorShare: t.integer().notNull(),
    burnShare: t.integer().notNull(),
    dividendShare: t.integer().notNull(),
    integratorShare: t.integer().notNull(),
    minimumDividendHolding: t.bigint().notNull(),
    /** The policy admitted at launch: protocol share and bounds of the tax, protocol fee recipient. */
    protocolTaxShare: t.integer().notNull(),
    minimumProtocolFeeRate: t.integer().notNull(),
    maximumProtocolFeeRate: t.integer().notNull(),
    protocolFeeRecipient: t.hex().notNull(),
    antiSnipeEnabled: t.boolean().notNull(),
    antiSnipeStartRate: t.integer().notNull(),
    antiSnipeWindow: t.integer().notNull(),
    launchTime: t.integer().notNull(),
    integrator: t.hex().notNull(), // 0x0 = none
    dividend: t.hex(),
    /** The creator's buy in the launch transaction (createLaunchAndBuy), if any. */
    launchBuyFundingToken: t.hex(),
    launchBuyAmountIn: t.bigint(),
    launchBuyTokens: t.bigint(),

    // market
    launchPriceWei: t.bigint().notNull(),
    priceWei: t.bigint().notNull(), // quote units per 1e18 tokens
    marketCapWei: t.bigint().notNull(), // price × (supply − burned)
    athMarketCapWei: t.bigint().notNull(),
    marketCapEthWei: t.bigint().notNull(),
    /** The confidential wrapper of this token (null until someone creates it). */
    wrapper: t.hex(),
    /** Tokens held wrapped ("redacted"): the common vault's balance. Public, because wrap and unwrap amounts are. */
    shieldedSupply: t.bigint().notNull(),
    volumeWei: t.bigint().notNull(),
    volumeEthWei: t.bigint().notNull(),
    tradeCount: t.integer().notNull(),
    buyCount: t.integer().notNull(),
    sellCount: t.integer().notNull(),
    holderCount: t.integer().notNull(),
    lastTradeAt: t.integer(),

    // tax in the quote asset
    feesWei: t.bigint().notNull(), // every quote fee (Trade.quoteFeeAmount)
    protocolFeesWei: t.bigint().notNull(), // protocol share, plus dividend shares redirected while nobody held shares
    creatorFeesWei: t.bigint().notNull(), // all creator fee slots
    dividendFeesWei: t.bigint().notNull(),
    integratorFeesWei: t.bigint().notNull(),
    antiSnipeFeesWei: t.bigint().notNull(),
    dividendRedirectedWei: t.bigint().notNull(),
    creatorEarnedEthWei: t.bigint().notNull(),
  }),
  (t) => ({
    launchedAtIdx: index().on(t.launchedAt),
    mcapEthIdx: index().on(t.marketCapEthWei),
    volumeEthIdx: index().on(t.volumeEthWei),
    lastTradeIdx: index().on(t.lastTradeAt),
    creatorIdx: index().on(t.creator),
    originalIdx: index().on(t.creatorOriginal),
    recipientIdx: index().on(t.creatorFeeRecipient),
    poolIdx: index().on(t.poolId),
  }),
)

/** Extra metadata key/values per token (mirrored into token.metadata). */
export const tokenMetadata = onchainTable(
  'token_metadata',
  (t) => ({ token: t.hex().notNull(), key: t.text().notNull(), value: t.text().notNull() }),
  (t) => ({ pk: primaryKey({ columns: [t.token, t.key] }) }),
)

/** One per swap in one of our pools: the hook's Trade with the amounts of the PoolManager's Swap (src/receipt.ts),
 *  corrected by BurnTaxCredited. */
export const trade = onchainTable(
  'trade',
  (t) => ({
    id: t.text().primaryKey(), // tx-logIndex of the Swap
    token: t.hex().notNull(),
    poolId: t.hex().notNull(),
    /** Who received the tokens (buy; for a buy-and-wrap, whose encrypted balance) or gave them (sell). */
    trader: t.hex().notNull(),
    executor: t.hex().notNull(), // the contract that called the PoolManager (router / adapter)
    isBuy: t.boolean().notNull(),
    /** Quote the trader paid (buy, tax included) or received (sell, after tax). */
    quoteAmount: t.bigint().notNull(),
    /** Tokens the trader received (buy) or gave (sell), burn allocation included on a sell, excluded on a buy. */
    tokenAmount: t.bigint().notNull(),
    ethValue: t.bigint().notNull(),
    feeWei: t.bigint().notNull(), // quote tax
    burnAmount: t.bigint().notNull(), // token tax (burn allocation)
    comment: t.hex().notNull(), // bytes32
    priceWei: t.bigint().notNull(), // after the swap
    timestamp: t.integer().notNull(),
    block: t.bigint().notNull(),
    tx: t.hex().notNull(),
    logIndex: t.integer().notNull(),
  }),
  (t) => ({
    tokenTimeIdx: index().on(t.token, t.timestamp),
    traderIdx: index().on(t.trader),
    timeIdx: index().on(t.timestamp),
  }),
)

/**
 * One wallet's trading position in one token, from its trades alone (tokens that arrived by plain transfer have no
 * cost here). Weighted-average cost: a buy adds its gross spend to `costWei`; a sell takes the average cost of the
 * tokens it sells out of `costWei` and books the rest of its net proceeds as realized profit (or loss). Unrealized =
 * held × price − costWei (the API adds it).
 */
export const position = onchainTable(
  'position',
  (t) => ({
    token: t.hex().notNull(),
    account: t.hex().notNull(),
    held: t.bigint().notNull(),
    costWei: t.bigint().notNull(),
    realizedWei: t.bigint().notNull(),
    bought: t.bigint().notNull(),
    boughtWei: t.bigint().notNull(),
    sold: t.bigint().notNull(),
    soldWei: t.bigint().notNull(),
    trades: t.integer().notNull(),
    firstAt: t.integer().notNull(),
    lastAt: t.integer().notNull(),
  }),
  (t) => ({ pk: primaryKey({ columns: [t.token, t.account] }), accountIdx: index().on(t.account) }),
)

export const candle = onchainTable(
  'candle',
  (t) => ({
    token: t.hex().notNull(),
    interval: t.integer().notNull(),
    bucket: t.integer().notNull(),
    open: t.bigint().notNull(),
    high: t.bigint().notNull(),
    low: t.bigint().notNull(),
    close: t.bigint().notNull(),
    volumeWei: t.bigint().notNull(),
    volumeEthWei: t.bigint().notNull(),
    trades: t.integer().notNull(),
  }),
  (t) => ({ pk: primaryKey({ columns: [t.token, t.interval, t.bucket] }) }),
)

/** Public balances from Transfer. Protocol accounts (hook, escrow, pool manager, dead, dividend trackers, the
 *  confidential layer's common vault…) are kept with `excluded` set and never count as holders. */
export const holder = onchainTable(
  'holder',
  (t) => ({
    token: t.hex().notNull(),
    account: t.hex().notNull(),
    balance: t.bigint().notNull(),
    excluded: t.boolean().notNull(),
    updatedAt: t.integer().notNull(),
  }),
  (t) => ({
    pk: primaryKey({ columns: [t.token, t.account] }),
    accountIdx: index().on(t.account),
    balanceIdx: index().on(t.token, t.balance),
  }),
)

/**
 * Fee escrow balances per recipient, currency and launch (from the hook's *TaxCredited logs). The escrow pays a
 * recipient's whole balance in a currency at once, so one Claimed settles that recipient's part of every launch.
 */
export const escrowCredit = onchainTable(
  'escrow_credit',
  (t) => ({
    recipient: t.hex().notNull(),
    currency: t.hex().notNull(),
    token: t.hex().notNull(),
    creditedWei: t.bigint().notNull(),
    claimedWei: t.bigint().notNull(),
    /** Of creditedWei, as a creator fee slot. */
    creatorWei: t.bigint().notNull(),
    lastClaimAt: t.integer(),
  }),
  (t) => ({
    pk: primaryKey({ columns: [t.recipient, t.currency, t.token] }),
    recipientIdx: index().on(t.recipient, t.currency),
    tokenIdx: index().on(t.token),
  }),
)

/** Escrow balance per recipient × currency (Credited − Claimed), i.e. what `owed()` returns. */
export const escrowBalance = onchainTable(
  'escrow_balance',
  (t) => ({
    recipient: t.hex().notNull(),
    currency: t.hex().notNull(),
    owedWei: t.bigint().notNull(),
    creditedWei: t.bigint().notNull(),
    claimedWei: t.bigint().notNull(),
    lastClaimAt: t.integer(),
  }),
  (t) => ({ pk: primaryKey({ columns: [t.recipient, t.currency] }) }),
)

/** Creator fee slots of each pool. */
export const feeSlot = onchainTable(
  'fee_slot',
  (t) => ({
    poolId: t.hex().notNull(),
    index: t.integer().notNull(),
    recipient: t.hex().notNull(),
    admin: t.hex().notNull(),
    weightBps: t.integer().notNull(),
    isCreator: t.boolean().notNull(),
    earnedWei: t.bigint().notNull(),
    updatedAt: t.integer().notNull(),
  }),
  (t) => ({ pk: primaryKey({ columns: [t.poolId, t.index] }), recipientIdx: index().on(t.recipient) }),
)

/** Dividend tracker of a token (MAGNITUDE 2^128). */
export const dividend = onchainTable(
  'dividend',
  (t) => ({
    id: t.hex().primaryKey(), // tracker clone
    token: t.hex().notNull(),
    totalShares: t.bigint().notNull(),
    magnifiedPerShare: t.bigint().notNull(),
    accruedWei: t.bigint().notNull(),
    allocatedWei: t.bigint().notNull(),
    paidWei: t.bigint().notNull(),
    shareholders: t.integer().notNull(),
  }),
  (t) => ({ tokenIdx: index().on(t.token) }),
)

/** One holder in one tracker. Claimable = pending + max(0, share × magnifiedPerShare / 2^128 − rewardDebt). */
export const dividendHolder = onchainTable(
  'dividend_holder',
  (t) => ({
    dividend: t.hex().notNull(),
    holder: t.hex().notNull(),
    token: t.hex().notNull(),
    share: t.bigint().notNull(),
    rewardDebt: t.bigint().notNull(),
    pending: t.bigint().notNull(),
    withdrawnWei: t.bigint().notNull(),
    receiver: t.hex(),
    excluded: t.boolean().notNull(),
  }),
  (t) => ({ pk: primaryKey({ columns: [t.dividend, t.holder] }), holderIdx: index().on(t.holder) }),
)

/** Creator announcements. The registry makes an announcementId unique per token only (isAnnouncementIdUsed[token][id]),
 *  so the key is (token, id): keyed by id alone, another token could post an integrator's predictable id first and
 *  the real announcement would be dropped by onConflictDoNothing. Description and URI are cleaned (src/text.ts). */
export const announcement = onchainTable(
  'announcement',
  (t) => ({
    id: t.hex().notNull(), // announcementId (bytes32)
    token: t.hex().notNull(),
    creator: t.hex().notNull(),
    description: t.text().notNull(),
    uri: t.text().notNull(),
    timestamp: t.integer().notNull(),
    tx: t.hex().notNull(),
  }),
  (t) => ({ pk: primaryKey({ columns: [t.token, t.id] }), tokenIdx: index().on(t.token, t.timestamp) }),
)

/** Registered quote assets (0x0 = ETH). */
export const quoteAsset = onchainTable('quote_asset', (t) => ({
  id: t.hex().primaryKey(),
  symbol: t.text().notNull(),
  decimals: t.integer().notNull(),
  registered: t.boolean().notNull(),
  startTickToken0Frame: t.integer().notNull(),
  revision: t.bigint().notNull(),
  updatedAt: t.integer().notNull(),
}))

/** The factory's current settings (singleton 'current'), re-read from the factory on every settings event. */
export const policy = onchainTable('policy', (t) => ({
  id: t.text().primaryKey(),
  configVersion: t.integer().notNull(),
  /** TaxPolicy as JSON (bounds, protocol fee configuration, anti-snipe configuration, minimum dividend holding). */
  taxPolicy: t.text().notNull(),
  launchSupply: t.bigint().notNull(),
  tickSpacing: t.integer().notNull(),
  nativeLaunchFee: t.bigint().notNull(),
  launchCreationEnabled: t.boolean().notNull(),
  /** Band template as JSON [{ lowerOffset, upperOffset, supplyShareBps }]. */
  bandTemplate: t.text().notNull(),
  launchBuyAdapter: t.hex().notNull(),
  updatedAt: t.integer().notNull(),
}))

/** Protocol totals (singleton 'global'); amounts in ETH equivalents. */
export const protocol = onchainTable('protocol', (t) => ({
  id: t.text().primaryKey(),
  tokenCount: t.integer().notNull(),
  tradeCount: t.integer().notNull(),
  traderCount: t.integer().notNull(),
  volumeWei: t.bigint().notNull(),
  feesWei: t.bigint().notNull(),
  protocolFeesWei: t.bigint().notNull(),
  creatorFeesWei: t.bigint().notNull(),
  dividendFeesWei: t.bigint().notNull(),
  integratorFeesWei: t.bigint().notNull(),
  antiSnipeFeesWei: t.bigint().notNull(),
  dividendsPaidWei: t.bigint().notNull(),
  claimedWei: t.bigint().notNull(),
  launchFeesWei: t.bigint().notNull(), // native launch fees (ETH)
  /** Launch tokens burned, summed across tokens (all have 18 decimals). */
  burnedTokens: t.bigint().notNull(),
}))

/** Protocol activity per hour (3600) and day (86400), ETH equivalents. */
export const statBucket = onchainTable(
  'stat_bucket',
  (t) => ({
    interval: t.integer().notNull(),
    bucket: t.integer().notNull(),
    volumeWei: t.bigint().notNull(),
    buyVolumeWei: t.bigint().notNull(),
    sellVolumeWei: t.bigint().notNull(),
    feesWei: t.bigint().notNull(),
    protocolFeesWei: t.bigint().notNull(),
    creatorFeesWei: t.bigint().notNull(),
    dividendFeesWei: t.bigint().notNull(),
    integratorFeesWei: t.bigint().notNull(),
    antiSnipeFeesWei: t.bigint().notNull(),
    claimedWei: t.bigint().notNull(),
    trades: t.integer().notNull(),
    buys: t.integer().notNull(),
    sells: t.integer().notNull(),
    traders: t.integer().notNull(),
    newTraders: t.integer().notNull(),
    launched: t.integer().notNull(),
  }),
  (t) => ({ pk: primaryKey({ columns: [t.interval, t.bucket] }) }),
)

export const bucketTrader = onchainTable(
  'bucket_trader',
  (t) => ({ interval: t.integer().notNull(), bucket: t.integer().notNull(), trader: t.hex().notNull() }),
  (t) => ({ pk: primaryKey({ columns: [t.interval, t.bucket, t.trader] }) }),
)

export const trader = onchainTable(
  'trader',
  (t) => ({
    id: t.hex().primaryKey(),
    firstTradeAt: t.integer().notNull(),
    volumeWei: t.bigint().notNull(), // ETH equivalents
    trades: t.integer().notNull(),
  }),
  (t) => ({ volumeIdx: index().on(t.volumeWei) }),
)

/**
 * Tokens moving into and out of the confidential layer. A wrap is a transfer of the token into the common vault, an
 * unwrap a transfer out of it; both amounts are public. `account` is whose balance it is about: for a wrap through
 * our shield router the recipient of the encrypted balance (`payer` paid), for a direct wrap the wallet that wrapped,
 * for an unwrap the wallet the tokens went to. What happens between encrypted balances is not visible and not here.
 */
export const shieldEvent = onchainTable(
  'shield_event',
  (t) => ({
    id: t.text().primaryKey(), // tx-logIndex of the token transfer
    token: t.hex().notNull(),
    kind: t.text().notNull(), // wrap | unwrap
    account: t.hex().notNull(),
    payer: t.hex(), // wraps through the shield router only
    amount: t.bigint().notNull(),
    /** True for a wrap that was a buy in the same transaction (buyAndShield). */
    bought: t.boolean().notNull(),
    timestamp: t.integer().notNull(),
    block: t.bigint().notNull(),
    tx: t.hex().notNull(),
  }),
  (t) => ({ tokenTimeIdx: index().on(t.token, t.timestamp), accountIdx: index().on(t.account), timeIdx: index().on(t.timestamp) }),
)

/** A wrap through the shield router between its token transfer and the router's Shielded log (same transaction):
 *  which shield_event the log completes. Empty between transactions. */
export const pendingShield = onchainTable('pending_shield', (t) => ({
  id: t.text().primaryKey(), // tx-token
  shieldEventId: t.text().notNull(),
}))

/** Addresses that hold launch tokens but are not holders: dividend trackers and confidential wrappers (static protocol contracts are known
 *  from the deployment and checked in code). */
export const protocolAccount = onchainTable('protocol_account', (t) => ({
  id: t.hex().primaryKey(),
  token: t.hex(),
  kind: t.text().notNull(), // dividend | wrapper
}))

export const tokenRelations = relations(token, ({ many }) => ({ trades: many(trade), holders: many(holder) }))
export const tradeRelations = relations(trade, ({ one }) => ({ tokenRef: one(token, { fields: [trade.token], references: [token.id] }) }))
export const holderRelations = relations(holder, ({ one }) => ({ tokenRef: one(token, { fields: [holder.token], references: [token.id] }) }))
