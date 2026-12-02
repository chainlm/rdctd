// The pure half of lib/live.ts: the live event as the indexer sends it and which react-query keys (lib/hooks.ts) it
// makes stale. No runtime imports, so it runs under node --test (lib/liveKeys.test.ts).

import type { QueryKey } from '@tanstack/react-query'

/** As sent by the indexer (LiveEvent in apps/indexer/src/api/live.ts). */
export interface LiveEvent {
  b: number
  t: number
  tokens: string[]
  accounts: string[]
  trades: boolean
  launches: boolean
  claims: boolean
  ann: boolean
  more: boolean
  reorg: boolean
}

/** An event that touches everything: after a reconnect or a hidden tab, when events may have been missed. */
export const CATCH_UP: LiveEvent = { b: 0, t: 0, tokens: [], accounts: [], trades: true, launches: true, claims: true, ann: true, more: true, reorg: true }

/** Leaders and series are heavy aggregates: refetched on events at most this often. */
export const SLOW_MS = 10_000
/** Polling while the stream is up: catches what no event names (plain transfers, metadata edits, fee slot changes). */
export const SAFETY_MS = 60_000

const TOKEN_SCOPED = new Set(['token', 'trades', 'candles', 'holders', 'fees', 'announcements'])
const ACCOUNT_SCOPED = new Set(['account', 'account-value'])

/**
 * Whether the query under `key` shows something `ev` changed. `slow` says whether the heavy aggregates may refetch on
 * this event (throttled by the caller). Keys are those of lib/hooks.ts; anything else (chain reads, prices, lag,
 * policy, quotes) is left alone.
 */
export function affects(key: QueryKey, ev: LiveEvent, slow: boolean): boolean {
  const [kind, id] = key
  if (typeof kind !== 'string') return false
  const all = ev.more || ev.reorg
  const any = ev.trades || ev.launches || ev.claims || ev.ann || ev.reorg
  const has = (list: string[]) => typeof id === 'string' && list.includes(id.toLowerCase())
  if (TOKEN_SCOPED.has(kind)) return all || has(ev.tokens)
  if (ACCOUNT_SCOPED.has(kind)) return all || has(ev.accounts)
  switch (kind) {
    case 'stats':
      return any
    case 'tokens':
      // rank, price, volume and the newest launches
      return ev.trades || ev.launches || ev.reorg
    case 'token-count':
      return ev.launches || ev.reorg
    case 'tokens-by-id':
      return all || (typeof id === 'string' && id.toLowerCase().split(',').some((x) => ev.tokens.includes(x)))
    case 'recent-trades':
      return ev.trades || ev.reorg
    case 'series':
    case 'leaders':
      return slow && (ev.trades || ev.launches || ev.claims || ev.reorg)
    default:
      return false
  }
}
