'use client'

import { useEffect, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useConnection, useBalance, usePublicClient, useReadContract, useReadContracts } from 'wagmi'
import { createPublicClient, erc20Abi, http, isAddress, parseAbi, zeroAddress, type Address, type Hex } from 'viem'
import {
  aggregatorAbi,
  dividendAbi,
  ETH_USD_PRICE_FEED,
  feeEscrowAbi,
  launchFactoryAbi,
  stateViewAbi,
  type TaxPolicy,
} from '@rdctd/sdk'
import { api, tokensKey, type TokenSort, type TokensPage, type ValueRange } from './api'
import { useLivePoll } from './live'
import { CHAIN, DEPLOYED, DEPLOYMENT, PRICE_RPC_URL } from './config'

// How often things refresh. The budget behind these numbers: a thousand visitors at once, with RPC calls as the
// largest cost. So (1) nothing public is read from the chain by a browser: prices, trades, holders and policy come
// from the indexer's API, which answers every visitor from one short-lived cache; (2) only a connected wallet reads
// the chain, for what is its own (balances, what it is owed) and for the price it is about to trade at; (3) every
// query stops while its tab is in the background (TanStack Query's default).
// The numbers below are the polling intervals while the live stream (lib/live.ts) is down. While it is up, the indexer
// queries refetch when an event names what they show, within about a second of the block, and poll only as a slow
// safety net (useLivePoll: SAFETY_MS).
/** One token's page: its price, trades and chart. */
const LIVE = 3_000
/** Lists of tokens: the grid moves when ranks change, a few seconds late is not seen. */
const LIST = 5_000
/** Totals. */
const SLOW = 10_000
/**
 * Chain reads of a connected wallet. They read the chain's default block tag, which for the Flashblocks chain is
 * `pending`: a transaction the wallet just confirmed (~200 ms) is visible at the next read.
 */
const CHAIN_LIVE = 2_000
const CHAIN_OWN = 6_000
const CHAIN_SLOW = 20_000
const fac = { address: DEPLOYMENT.factory, abi: launchFactoryAbi } as const
const lc = (a: string | undefined) => (a ?? '').toLowerCase()

// ---------------------------------------------------------------------------
// Indexer
// ---------------------------------------------------------------------------

export const useStats = () => useQuery({ queryKey: ['stats'], queryFn: api.stats, refetchInterval: useLivePoll(SLOW), enabled: DEPLOYED })

/** Index lag, for the status notice; an unreachable indexer is an error here, not a retry storm. */
export const useIndexerLag = () =>
  useQuery({ queryKey: ['lag'], queryFn: api.lag, refetchInterval: 15_000, retry: 1, enabled: DEPLOYED })

export const useSeries = (interval: 3600 | 86400, since: number) =>
  useQuery({
    queryKey: ['series', interval, since],
    queryFn: () => api.series(interval, since),
    refetchInterval: useLivePoll(10_000),
    placeholderData: keepPreviousData,
    enabled: DEPLOYED,
  })

export const useLeaders = (since: number) =>
  useQuery({
    queryKey: ['leaders', since],
    queryFn: () => api.leaders(since),
    refetchInterval: useLivePoll(15_000),
    placeholderData: keepPreviousData,
    enabled: DEPLOYED,
  })

/** Registered quote assets with their opening ticks. */
export const useQuoteRows = () =>
  useQuery({ queryKey: ['quotes'], queryFn: api.quotes, refetchInterval: 30_000, enabled: DEPLOYED })

/** The factory's current settings as indexed (tax policy, supply, tick spacing, launch fee, creation switch). */
export const usePolicy = () =>
  useQuery({ queryKey: ['policy'], queryFn: api.policy, refetchInterval: 30_000, enabled: DEPLOYED })

export const useTokens = (sort: TokenSort, q: string, quote?: string, page?: TokensPage) =>
  useQuery({
    queryKey: tokensKey(sort, q, quote, page),
    queryFn: () => api.tokens(sort, q, quote, page),
    refetchInterval: useLivePoll(LIST),
    placeholderData: keepPreviousData,
    enabled: DEPLOYED,
  })

/** How many tokens a list has in all (for its page numbers); undefined while unknown or when the API cannot say. */
export const useTokenCount = (q: string, quote?: string, exclude?: string) =>
  useQuery({
    queryKey: ['token-count', q, lc(quote), lc(exclude)],
    queryFn: () => api.tokenCount(q, quote, exclude),
    refetchInterval: useLivePoll(15_000),
    retry: 0,
    placeholderData: keepPreviousData,
    enabled: DEPLOYED,
  })

export const useTokensByIds = (ids: string[]) =>
  useQuery({
    queryKey: ['tokens-by-id', ids.join(',')],
    queryFn: () => api.tokensByIds(ids),
    refetchInterval: useLivePoll(LIST),
    placeholderData: keepPreviousData,
    enabled: DEPLOYED && ids.length > 0,
  })

export const useRecentTrades = () =>
  useQuery({ queryKey: ['recent-trades'], queryFn: api.recentTrades, refetchInterval: useLivePoll(LIVE), enabled: DEPLOYED })

/** Latest wraps and unwraps across every token. */
export const useRecentShield = () =>
  useQuery({ queryKey: ['recent-shield'], queryFn: api.recentShield, refetchInterval: useLivePoll(LIVE), enabled: DEPLOYED })

/** One token with its pool, fee slots, dividend tracker and policy; null when the indexer does not know it (yet). */
export const useTokenDetail = (address: string | undefined) =>
  useQuery({
    queryKey: ['token', lc(address)],
    queryFn: () => api.token(address!).catch(() => null),
    refetchInterval: useLivePoll(LIVE),
    enabled: DEPLOYED && !!address && isAddress(address) && address !== zeroAddress,
  })

export const useTrades = (address: string) =>
  useQuery({ queryKey: ['trades', lc(address)], queryFn: () => api.trades(address), refetchInterval: useLivePoll(LIVE), enabled: DEPLOYED })

export const useHolders = (address: string) =>
  useQuery({ queryKey: ['holders', lc(address)], queryFn: () => api.holders(address), refetchInterval: useLivePoll(10_000), enabled: DEPLOYED })

export const useAnnouncements = (address: string) =>
  useQuery({
    queryKey: ['announcements', lc(address)],
    queryFn: () => api.announcements(address),
    refetchInterval: useLivePoll(10_000),
    enabled: DEPLOYED,
  })

export const useTokenFees = (address: string) =>
  useQuery({ queryKey: ['fees', lc(address)], queryFn: () => api.fees(address), refetchInterval: useLivePoll(10_000), enabled: DEPLOYED })

export const useCandles = (token: string, interval: number) =>
  useQuery({
    queryKey: ['candles', lc(token), interval],
    queryFn: () => api.candles(token, interval),
    refetchInterval: useLivePoll(LIVE),
    placeholderData: keepPreviousData,
    enabled: DEPLOYED,
  })

export const useAccountData = (account: Address | undefined) =>
  useQuery({
    queryKey: ['account', lc(account)],
    queryFn: () => api.account(account!),
    refetchInterval: useLivePoll(5_000),
    placeholderData: keepPreviousData,
    enabled: DEPLOYED && !!account,
  })

export const useAccountValue = (account: Address | undefined, range: ValueRange) =>
  useQuery({
    queryKey: ['account-value', lc(account), range],
    queryFn: () => api.accountValue(account!, range),
    refetchInterval: useLivePoll(30_000),
    placeholderData: keepPreviousData,
    enabled: DEPLOYED && !!account,
  })

// ---------------------------------------------------------------------------
// Chain
// ---------------------------------------------------------------------------

/** Wall-clock seconds, ticking every `ms`. */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000))
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), ms)
    return () => clearInterval(t)
  }, [ms])
  return now
}

/** The factory settings a launch is checked against, read live (the indexer can trail a governance change). */
export function useFactoryState() {
  const q = useReadContracts({
    contracts: [
      { ...fac, functionName: 'configVersion' },
      { ...fac, functionName: 'tickSpacing' },
      { ...fac, functionName: 'taxPolicy' },
      { ...fac, functionName: 'nativeLaunchFee' },
      { ...fac, functionName: 'launchCreationEnabled' },
      { ...fac, functionName: 'launchSupply' },
      { ...fac, functionName: 'launchBuyAdapter' },
      { ...fac, functionName: 'owner' },
    ],
    // one multicall; the launch itself reads these again at the moment it is sent
    query: { enabled: DEPLOYED, refetchInterval: 60_000, staleTime: 30_000 },
  })
  const r = (i: number) => q.data?.[i]?.result
  return {
    loaded: !!q.data,
    configVersion: r(0) as bigint | undefined,
    tickSpacing: r(1) === undefined ? undefined : Number(r(1)),
    taxPolicy: r(2) as TaxPolicy | undefined,
    nativeLaunchFee: r(3) as bigint | undefined,
    launchCreationEnabled: (r(4) as boolean | undefined) ?? false,
    launchSupply: r(5) as bigint | undefined,
    launchBuyAdapter: (r(6) as Address | undefined) ?? zeroAddress,
    owner: r(7) as Address | undefined,
    refetch: q.refetch,
  }
}

/** The launchpad owner (the header shows the admin link to it). */
export function useFactoryOwner() {
  const q = useReadContract({ ...fac, functionName: 'owner', query: { enabled: DEPLOYED, staleTime: 60_000 } })
  return q.data as Address | undefined
}

/** The pool's price read from the chain (StateView: sqrtPriceX96, tick), for a connected wallet only: it is the
 *  price that wallet trades at. Everyone else sees the indexer's price, a second or two behind, and costs no RPC
 *  call; both fields are undefined then. */
export function usePoolLive(poolId: Hex | undefined) {
  const { isConnected } = useConnection()
  const q = useReadContract({
    address: DEPLOYMENT.stateView,
    abi: stateViewAbi,
    functionName: 'getSlot0',
    args: [poolId ?? '0x0000000000000000000000000000000000000000000000000000000000000000'],
    query: { enabled: DEPLOYED && !!poolId && isConnected, placeholderData: keepPreviousData, refetchInterval: CHAIN_LIVE },
  })
  const s = (isConnected ? q.data : undefined) as readonly [bigint, number, number, number] | undefined
  return { sqrtPriceX96: s?.[0], tick: s?.[1] }
}

/** Creator rights of a launch, live: current and pending creator, fee recipient, whether metadata is editable. */
export function useCreatorRights(token: Address | undefined) {
  const { isConnected } = useConnection()
  const q = useReadContract({
    ...fac,
    functionName: 'creatorRights',
    args: [token ?? zeroAddress],
    // read once for everyone (a launch seconds old is known to the factory before the indexer); kept fresh only for
    // a connected wallet, which may be the creator acting on it
    query: { enabled: DEPLOYED && !!token, staleTime: 60_000, refetchInterval: isConnected ? CHAIN_SLOW : false },
  })
  return { rights: q.data, refetch: q.refetch }
}

/** An ERC-20 balance (launch tokens are ERC-20s). */
export function useTokenBalance(token: Address | undefined, account: Address | undefined) {
  const q = useReadContract({
    address: token,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: [account ?? zeroAddress],
    query: { enabled: !!token && !!account, placeholderData: keepPreviousData, refetchInterval: CHAIN_OWN },
  })
  return { balance: (q.data as bigint | undefined) ?? 0n, loaded: q.data !== undefined, refetch: q.refetch }
}

const MAX = 2n ** 256n - 1n

/** The account's balance of a quote asset and, for an ERC-20, what `spender` may pull (ETH needs no approval). */
export function useQuoteBalance(quote: Address | undefined, account: Address | undefined, spender: Address | undefined) {
  const who = account ?? zeroAddress
  const isEth = !quote || quote === zeroAddress
  const eth = useBalance({ address: account, query: { enabled: !!account && isEth, refetchInterval: CHAIN_OWN } })
  const q = useReadContracts({
    contracts: [
      { address: quote, abi: erc20Abi, functionName: 'balanceOf', args: [who] },
      { address: quote, abi: erc20Abi, functionName: 'allowance', args: [who, spender ?? zeroAddress] },
    ],
    query: { enabled: !!account && !isEth, refetchInterval: CHAIN_OWN },
  })
  if (isEth) return { balance: eth.data?.value ?? 0n, allowance: MAX, loaded: eth.data !== undefined, refetch: eth.refetch }
  const r = (i: number) => (q.data?.[i]?.result as bigint | undefined) ?? 0n
  return { balance: r(0), allowance: spender ? r(1) : 0n, loaded: q.data !== undefined, refetch: q.refetch }
}

/** What FeeEscrow owes `account` in each of `currencies` (live `owed`). */
export function useEscrowOwed(account: Address | undefined, currencies: Address[]) {
  const q = useReadContracts({
    contracts: currencies.map((c) => ({
      address: DEPLOYMENT.escrow,
      abi: feeEscrowAbi,
      functionName: 'owed' as const,
      args: [account ?? zeroAddress, c] as const,
    })),
    query: { enabled: DEPLOYED && !!account && currencies.length > 0, refetchInterval: CHAIN_SLOW },
  })
  return {
    owed: currencies.map((c, i) => ({ currency: c, amount: (q.data?.[i]?.result as bigint | undefined) ?? 0n })),
    loaded: !!q.data,
    refetch: q.refetch,
  }
}

/** A dividend tracker's state and the account's position in it, live. */
export function useDividend(dividend: Address | undefined | null, account: Address | undefined) {
  const d = dividend ?? zeroAddress
  const who = account ?? zeroAddress
  const q = useReadContracts({
    contracts: [
      { address: d, abi: dividendAbi, functionName: 'totalShares' },
      { address: d, abi: dividendAbi, functionName: 'minimumDividendHolding' },
      { address: d, abi: dividendAbi, functionName: 'totalDividendsAllocated' },
      { address: d, abi: dividendAbi, functionName: 'totalDividendsWithdrawn' },
      { address: d, abi: dividendAbi, functionName: 'withdrawableDividendOf', args: [who] },
      { address: d, abi: dividendAbi, functionName: 'userInfo', args: [who] },
      { address: d, abi: dividendAbi, functionName: 'excludedFromDividends', args: [who] },
      { address: d, abi: dividendAbi, functionName: 'rewardToken' },
    ],
    // the tracker's totals also come from the indexer; the chain is read for a connected holder's own position
    query: { enabled: DEPLOYED && !!dividend && dividend !== zeroAddress && !!account, refetchInterval: CHAIN_SLOW },
  })
  const r = (i: number) => q.data?.[i]?.result
  const info = r(5) as readonly [bigint, bigint, bigint] | undefined
  return {
    loaded: !!q.data,
    totalShares: (r(0) as bigint | undefined) ?? 0n,
    minimumHolding: (r(1) as bigint | undefined) ?? 0n,
    allocated: (r(2) as bigint | undefined) ?? 0n,
    withdrawn: (r(3) as bigint | undefined) ?? 0n,
    withdrawable: account ? ((r(4) as bigint | undefined) ?? 0n) : 0n,
    share: info?.[0] ?? 0n,
    excluded: (r(6) as boolean | undefined) ?? false,
    rewardToken: r(7) as Address | undefined,
    refetch: q.refetch,
  }
}

const ethUsdClient = createPublicClient({ transport: http(PRICE_RPC_URL) })

/** ETH/USD for display: the indexer reads Chainlink on Ethereum mainnet once a minute; the browser only calls that RPC
 *  itself if the indexer cannot answer. */
export function useEthUsd(): number {
  const q = useQuery({
    queryKey: ['eth-usd'],
    queryFn: async () => {
      if (DEPLOYED) {
        try {
          return (await api.prices()).ethUsd
        } catch {}
      }
      const [, answer] = await ethUsdClient.readContract({ address: ETH_USD_PRICE_FEED, abi: aggregatorAbi, functionName: 'latestRoundData' })
      return Number(answer) / 1e8
    },
    refetchInterval: 60_000,
    staleTime: 60_000,
  })
  return q.data ?? 0
}

/**
 * A deadline for a transaction, counted on the chain's clock, not this device's. A device clock that runs behind
 * would put the deadline in the past and the transaction would revert; one that runs ahead would leave it open far
 * longer than meant. The difference between the two clocks is read from the latest block and kept for a minute.
 */
export function useDeadline(seconds = 600): () => bigint {
  const client = usePublicClient()
  const q = useQuery({
    queryKey: ['clock-offset'],
    queryFn: async () => Number((await client!.getBlock()).timestamp) - Math.floor(Date.now() / 1000),
    enabled: !!client,
    staleTime: 60_000,
    refetchInterval: 60_000,
  })
  // a chain a little behind this device is normal (the latest block is seconds old): only a clock ahead matters
  const offset = Math.max(0, q.data ?? 0)
  return () => BigInt(Math.floor(Date.now() / 1000) + offset + seconds)
}
