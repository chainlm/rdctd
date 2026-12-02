import { INDEXER_URL } from './config'

// Types of the indexer's REST API (apps/indexer/src/api/index.ts). Bigints are serialized as decimal strings; rates
// are the contracts' PERCENTAGE_SCALE (1e8 = 100%). Amounts called *Wei are in the token's quote asset unless the name
// says Eth (ETH equivalents).

type Big = string
type Hex = `0x${string}`

/** The 24 h figures every token row carries (from the 15-minute candles). */
export interface DayFields {
  volume24hWei: Big
  volume24hEthWei: Big
  trades24h: number
  /** Price change over 24 h in basis points (1234 = +12.34%). */
  change24hBps: number
  price24hAgoWei: Big
  mcap24hAgoWei: Big
}

/** A token as the indexer stores it (account rows carry this without the 24 h fields). */
export interface TokenBase {
  id: Hex
  name: string
  symbol: string
  contractURI: string
  /** Extra onchain key/values (image, description, website, x, telegram, …). A JSON string in lists, an object on
   *  /tokens/:a; read it with `tokenMeta()`. */
  metadata: string | Record<string, string>
  metadataEditable: boolean
  /** The launch's `creator` as the factory recorded it at launch: the wallet the creator rights were given to, which
   *  is not the sending wallet when the rights went to someone else. */
  creatorOriginal: Hex
  /** The wallet that sent the launch transaction. Absent on rows from an older indexer API. */
  launcher?: Hex
  creator: Hex
  pendingCreator: Hex | null
  creatorFeeRecipient: Hex
  quote: Hex
  quoteSymbol: string
  quoteDecimals: number
  poolId: Hex
  tokenIsCurrency0: boolean
  tickSpacing: number
  supply: Big
  burned: Big
  burnTaxed: Big
  launchedAt: number
  launchedBlock: Big
  launchedTx: Hex
  configVersion: number
  buyTaxRate: number
  sellTaxRate: number
  creatorShare: number
  burnShare: number
  dividendShare: number
  integratorShare: number
  minimumDividendHolding: Big
  protocolTaxShare: number
  minimumProtocolFeeRate: number
  maximumProtocolFeeRate: number
  protocolFeeRecipient: Hex
  antiSnipeEnabled: boolean
  antiSnipeStartRate: number
  antiSnipeWindow: number
  launchTime: number
  integrator: Hex
  dividend: Hex | null
  launchBuyFundingToken: Hex | null
  launchBuyAmountIn: Big | null
  launchBuyTokens: Big | null
  launchPriceWei: Big
  priceWei: Big
  marketCapWei: Big
  athMarketCapWei: Big
  marketCapEthWei: Big
  /** The token's confidential wrapper (null until someone creates it). */
  wrapper: Hex | null
  /** Tokens held wrapped ("redacted"), in token base units. Public: wrap and unwrap amounts are. */
  shieldedSupply: Big
  volumeWei: Big
  volumeEthWei: Big
  tradeCount: number
  buyCount: number
  sellCount: number
  holderCount: number
  lastTradeAt: number | null
  feesWei: Big
  protocolFeesWei: Big
  creatorFeesWei: Big
  dividendFeesWei: Big
  integratorFeesWei: Big
  antiSnipeFeesWei: Big
  dividendRedirectedWei: Big
  creatorEarnedEthWei: Big
}

/** A token list row: the stored token plus its 24 h figures. */
export interface TokenRow extends TokenBase, DayFields {
  /** Hourly closes of the last 24 traded hours within a week (only with spark=1), oldest first. */
  spark?: Big[]
}

export interface PoolRow {
  sqrtPriceX96: Big
  tick: number
  seeded: Big
  currency0: Hex
  currency1: Hex
}

export interface FeeSlotRow {
  poolId: Hex
  index: number
  recipient: Hex
  admin: Hex
  weightBps: number
  isCreator: boolean
  earnedWei: Big
  updatedAt: number
}

export interface DividendRow {
  id: Hex
  token: Hex
  totalShares: Big
  magnifiedPerShare: Big
  accruedWei: Big
  allocatedWei: Big
  paidWei: Big
  shareholders: number
}

/** `FeeMath.TaxPolicy` as JSON (numbers for uint32, a string for the uint256). */
export interface TaxPolicyJson {
  taxFeeBounds: { minimumBuyTaxRate: number; maximumBuyTaxRate: number; minimumSellTaxRate: number; maximumSellTaxRate: number }
  protocolFeeConfiguration: { protocolTaxShare: number; minimumProtocolFeeRate: number; maximumProtocolFeeRate: number; protocolFeeRecipient: Hex }
  antiSnipeConfiguration: { startTotalFeeRate: number; windowSeconds: number }
  minimumDividendHoldingRequirement: Big | number
}

/** The factory's current settings (GET /policy). */
export interface PolicyRow {
  id: string
  configVersion: number
  taxPolicy: TaxPolicyJson
  launchSupply: Big
  tickSpacing: number
  nativeLaunchFee: Big
  launchCreationEnabled: boolean
  bandTemplate: { lowerOffset: number; upperOffset: number; supplyShareBps: number }[]
  launchBuyAdapter: Hex
  updatedAt: number
}

export interface TokenDetail {
  token: TokenRow
  pool: PoolRow | null
  feeSlots: FeeSlotRow[]
  dividend: DividendRow | null
  policy: PolicyRow | null
}

export interface TradeRow {
  id: string
  token: Hex
  poolId: Hex
  /** Who received the tokens (buy; for a buy-and-redact, whose encrypted balance) or gave them (sell). */
  trader: Hex
  executor: Hex
  isBuy: boolean
  /** Quote the trader paid (buy, tax included) or received (sell, after tax). */
  quoteAmount: Big
  tokenAmount: Big
  ethValue: Big
  feeWei: Big
  burnAmount: Big
  comment: Hex
  priceWei: Big
  timestamp: number
  block: Big
  tx: Hex
  logIndex: number
}

export interface CandleRow {
  token: Hex
  interval: number
  bucket: number
  open: Big
  high: Big
  low: Big
  close: Big
  volumeWei: Big
  volumeEthWei: Big
  trades: number
}

export interface HolderRow {
  token: Hex
  account: Hex
  balance: Big
  excluded: boolean
  updatedAt: number
}

export interface AnnouncementRow {
  id: Hex
  token: Hex
  creator: Hex
  description: string
  uri: string
  timestamp: number
  tx: Hex
}

export interface EscrowCreditRow {
  recipient: Hex
  currency: Hex
  token: Hex
  creditedWei: Big
  claimedWei: Big
  creatorWei: Big
  lastClaimAt: number | null
}

export interface TokenFees {
  totals: {
    feesWei: Big
    protocolFeesWei: Big
    creatorFeesWei: Big
    dividendFeesWei: Big
    integratorFeesWei: Big
    antiSnipeFeesWei: Big
    dividendRedirectedWei: Big
    burnTaxed: Big
  }
  quote: { address: Hex; symbol: string; decimals: number }
  recipients: EscrowCreditRow[]
  feeSlots: FeeSlotRow[]
}

/** The fields of a token that come with trades, leaders and account rows. */
export interface TokenMetaRow {
  id: Hex
  name: string
  symbol: string
  contractURI: string
  metadata: string | Record<string, string>
  quote: Hex
  quoteSymbol: string
  quoteDecimals: number
  priceWei: Big
}

export type RecentTrade = { trade: TradeRow } & TokenMetaRow

/** A wrap into or an unwrap out of the confidential layer (amounts are public). */
export interface ShieldRow {
  id: string
  token: Hex
  kind: 'wrap' | 'unwrap'
  /** Whose balance: the recipient of a wrap, the wallet an unwrap paid out to. */
  account: Hex
  /** Who paid, for a wrap through the shield router. */
  payer: Hex | null
  amount: Big
  /** A wrap that was a buy in the same transaction (Buy & redact). */
  bought: boolean
  timestamp: number
  block: Big
  tx: Hex
}

export type RecentShield = { event: ShieldRow } & TokenMetaRow

export interface QuoteRow {
  /** 0x0 = ETH */
  id: Hex
  symbol: string
  decimals: number
  registered: boolean
  startTickToken0Frame: number
  revision: Big
  updatedAt: number
  /** ETH wei per whole unit, from the indexer's price source for this asset; "0" when it has none. */
  ethPerUnitWei?: string
  /** How the indexer prices it: eth, usd, fixed, v4pool, launch or none (lib/pairs.ts `pricingOfKind`). */
  priceKind?: string
}

export interface ProtocolRow {
  id: string
  tokenCount: number
  tradeCount: number
  traderCount: number
  volumeWei: Big
  feesWei: Big
  protocolFeesWei: Big
  creatorFeesWei: Big
  dividendFeesWei: Big
  integratorFeesWei: Big
  antiSnipeFeesWei: Big
  dividendsPaidWei: Big
  claimedWei: Big
  launchFeesWei: Big
  burnedTokens: Big
}

/** Protocol activity in one hour or one day (GET /stats/series), ETH equivalents. */
export interface SeriesRow {
  interval: number
  bucket: number
  volumeWei: Big
  buyVolumeWei: Big
  sellVolumeWei: Big
  feesWei: Big
  protocolFeesWei: Big
  creatorFeesWei: Big
  dividendFeesWei: Big
  integratorFeesWei: Big
  antiSnipeFeesWei: Big
  claimedWei: Big
  trades: number
  buys: number
  sells: number
  traders: number
  newTraders: number
  launched: number
}

export interface Leaders {
  tokens: (TokenMetaRow & { marketCapWei: Big; volumeWei: Big; trades: number })[]
  traders: { account: Hex; volumeWei: Big; trades: number }[]
  creators: { account: Hex; earnedEthWei: Big; tokens: number }[]
}

/** How far the index trails the chain (GET /lag). */
export interface LagRow {
  now: number
  indexed: { number: number; timestamp: number } | null
  head: { number: number; timestamp: number } | null
  lagSeconds: number | null
  lagBlocks: number | null
  lastTradeAt: number | null
  build?: string | null
}

/** A wallet's trading position in one token (weighted-average cost; amounts in the token's quote asset). */
export interface PositionRow {
  token: Hex
  account: Hex
  held: Big
  costWei: Big
  realizedWei: Big
  bought: Big
  boughtWei: Big
  sold: Big
  soldWei: Big
  trades: number
  firstAt: number
  lastAt: number
}

export interface TraderRow {
  id: Hex
  firstTradeAt: number
  volumeWei: Big
  trades: number
}

export interface EscrowBalance {
  recipient: Hex
  currency: Hex
  owedWei: Big
  creditedWei: Big
  claimedWei: Big
  lastClaimAt: number | null
  /** Which launches it came from. */
  tokens: (EscrowCreditRow & { symbol: string; name: string })[]
}

export interface DividendPosition {
  dividend: Hex
  holder: Hex
  token: TokenMetaRow
  share: Big
  rewardDebt: Big
  pending: Big
  withdrawnWei: Big
  receiver: Hex | null
  excluded: boolean
  /** What the tracker owes the holder now (quote units). */
  claimableWei: Big
  totalShares: Big
}

export interface AccountData {
  holdings: { holder: HolderRow; token: TokenBase; position: PositionRow | null; unrealizedWei: Big | null }[]
  closed: { position: PositionRow; token: TokenMetaRow }[]
  trades: RecentTrade[]
  /** Tokens it launched, holds creator rights for, or receives creator fees for. */
  launches: TokenBase[]
  escrow: EscrowBalance[]
  dividends: DividendPosition[]
  trader: TraderRow | null
  firstSeenAt: number | null
}

export type ValueRange = '7d' | '30d' | '90d' | 'all'

/** What a wallet's launch tokens were worth at the end of each bucket, per quote asset (GET /accounts/:a/value). */
export interface AccountValue {
  interval: number
  start: number
  buckets: { t: number; values: Record<Hex, Big> }[]
  quotes: { address: Hex; symbol: string; decimals: number }[]
}

export type TokenSort = 'new' | 'mcap' | 'volume' | 'volume24h' | 'change24h' | 'active'

// Cache buster for reads the CDN may hold (lib/live.ts sets it): the block of the newest change the live stream
// announced. Every visitor who got the same event asks for the same `?b=`, so they share one fresh CDN copy, and a
// read after the next change is a new cache key instead of an up-to-TTL-old copy. The indexer ignores the parameter.
let liveBlock = 0
/** Moves forward only; called by the live stream on its hello and on every change event. */
export function setLiveBlock(b: number) {
  if (Number.isSafeInteger(b) && b > liveBlock) liveBlock = b
}
export const getLiveBlock = () => liveBlock
/** Paths the live stream covers; the rest (/prices, /lag, /policy, /quotes) keep their plain URL and its CDN copy. */
const LIVE_PATH = /^\/(stats|tokens|trades|accounts)(\/|\?|$)/

async function get<T>(path: string): Promise<T> {
  const bust = liveBlock && LIVE_PATH.test(path) ? `${path.includes('?') ? '&' : '?'}b=${liveBlock}` : ''
  const res = await fetch(`${INDEXER_URL}${path}${bust}`, { cache: 'no-store' })
  if (!res.ok) throw new Error(`indexer ${res.status}`)
  return res.json() as Promise<T>
}

/** Query string of a token list (also the server prefetch path, so both build the same URL). */
export function tokensPath(sort: TokenSort, q: string, quote?: string, page?: TokensPage): string {
  return `/tokens?sort=${sort}${tokenFilterQuery(q, quote, page?.exclude)}&limit=${page?.limit ?? 60}${page?.offset ? `&offset=${page.offset}` : ''}&spark=1`
}
/** One page of a token list: how many, from where, and a token left out (the one a list pins in front). */
export interface TokensPage {
  limit: number
  offset: number
  exclude?: string
}
const tokenFilterQuery = (q: string, quote?: string, exclude?: string) =>
  `${q ? `&q=${encodeURIComponent(q)}` : ''}${quote ? `&quote=${quote}` : ''}${exclude ? `&exclude=${exclude.toLowerCase()}` : ''}`
/** The query key of a token list page (the server prefetch uses it too, so the first paint is already filled). */
export const tokensKey = (sort: TokenSort, q: string, quote: string | undefined, page?: TokensPage) =>
  ['tokens', sort, q, (quote ?? '').toLowerCase(), page?.limit ?? 60, page?.offset ?? 0, (page?.exclude ?? '').toLowerCase()] as const

export const api = {
  stats: () => get<ProtocolRow | null>('/stats'),
  lag: () => get<LagRow>('/lag'),
  prices: () => get<{ ethUsd: number; at: number }>('/prices'),
  quotes: () => get<QuoteRow[]>('/quotes'),
  policy: () => get<PolicyRow | null>('/policy'),
  series: (interval: 3600 | 86400, since: number) => get<SeriesRow[]>(`/stats/series?interval=${interval}&since=${since}`),
  leaders: (since: number) => get<Leaders>(`/stats/leaders?since=${since}`),
  tokens: (sort: TokenSort, q: string, quote?: string, page?: TokensPage) => get<TokenRow[]>(tokensPath(sort, q, quote, page)),
  tokenCount: (q: string, quote?: string, exclude?: string) => get<{ count: number }>(`/tokens/count?${tokenFilterQuery(q, quote, exclude).slice(1)}`),
  tokensByIds: (ids: string[]) => get<TokenRow[]>(`/tokens?ids=${ids.join(',')}&sort=active&limit=100&spark=1`),
  token: (a: string) => get<TokenDetail>(`/tokens/${a.toLowerCase()}`),
  recentTrades: () => get<RecentTrade[]>('/trades/recent?limit=30'),
  recentShield: () => get<RecentShield[]>('/shield/recent?limit=30'),
  shield: (a: string) => get<ShieldRow[]>(`/tokens/${a.toLowerCase()}/shield?limit=100`),
  trades: (a: string, before?: number) =>
    get<TradeRow[]>(`/tokens/${a.toLowerCase()}/trades?limit=100${before ? `&before=${before}` : ''}`),
  candles: (a: string, interval: number) => get<CandleRow[]>(`/tokens/${a.toLowerCase()}/candles?interval=${interval}`),
  holders: (a: string) => get<HolderRow[]>(`/tokens/${a.toLowerCase()}/holders`),
  announcements: (a: string) => get<AnnouncementRow[]>(`/tokens/${a.toLowerCase()}/announcements`),
  fees: (a: string) => get<TokenFees>(`/tokens/${a.toLowerCase()}/fees`),
  account: (a: string) => get<AccountData>(`/accounts/${a.toLowerCase()}?trades=100`),
  accountValue: (a: string, range: ValueRange) => get<AccountValue>(`/accounts/${a.toLowerCase()}/value?range=${range}`),
}
