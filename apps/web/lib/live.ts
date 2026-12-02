// Live updates from the indexer (GET /live, Server-Sent Events; apps/indexer/src/api/live.ts). One EventSource per tab:
// each `change` event names the block, the tokens and accounts it touched and which kinds of rows moved, and is mapped
// here to the react-query keys of lib/hooks.ts that show them. Only queries on screen refetch (invalidateQueries
// refetches active queries and marks the rest stale). While the stream is up, polling drops to a slow safety net
// (useLivePoll); while it is down, the hooks poll as fast as before.

import { useSyncExternalStore } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import { setLiveBlock } from './api'
import { DEPLOYED, INDEXER_URL } from './config'
import { affects, CATCH_UP, SAFETY_MS, SLOW_MS, type LiveEvent } from './liveKeys'

export { affects, type LiveEvent } from './liveKeys'

// ---------------------------------------------------------------------------
// Connection state (one per tab)
// ---------------------------------------------------------------------------

let connected = false
const listeners = new Set<() => void>()
function setConnected(v: boolean) {
  if (v === connected) return
  connected = v
  for (const l of listeners) l()
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** Whether the live stream is up in this tab (false on the server and until the first `hello`). */
export const useLiveConnected = () => useSyncExternalStore(subscribe, () => connected, () => false)

/** A query's polling interval: its usual `ms` while the stream is down, the slow safety net while it is up. */
export function useLivePoll(ms: number): number {
  return useLiveConnected() ? Math.max(ms, SAFETY_MS) : ms
}

/** Hidden this long, the tab closes its stream (a quick switch away keeps it). */
const HIDDEN_CLOSE_MS = 30_000
const BACKOFF_MIN = 1_000
const BACKOFF_MAX = 30_000

let started: QueryClient | null = null

/** Opens the tab's stream and keeps it open; a second call with the same client does nothing. Returns a stop. */
export function startLive(qc: QueryClient): () => void {
  if (!DEPLOYED || typeof window === 'undefined' || typeof EventSource === 'undefined' || started === qc) return () => {}
  started = qc
  let es: EventSource | null = null
  let retry: ReturnType<typeof setTimeout> | null = null
  let hiddenTimer: ReturnType<typeof setTimeout> | null = null
  let backoff = BACKOFF_MIN
  let lastSlow = 0
  // something may have changed that this tab did not apply (stream down, or events while hidden)
  let missed = false
  let stopped = false

  const apply = (ev: LiveEvent) => {
    const now = Date.now()
    const slow = now - lastSlow >= SLOW_MS
    if (slow && (ev.trades || ev.launches || ev.claims || ev.reorg)) lastSlow = now
    void qc.invalidateQueries({ predicate: (q) => affects(q.queryKey, ev, slow) })
  }

  const close = () => {
    es?.close()
    es = null
    setConnected(false)
  }

  const open = () => {
    if (stopped || es || document.visibilityState === 'hidden') return
    const src = new EventSource(`${INDEXER_URL}/live`)
    es = src
    src.addEventListener('hello', (e) => {
      const h = safeParse<{ b?: number; c?: number }>((e as MessageEvent).data)
      backoff = BACKOFF_MIN
      if (h?.c) setLiveBlock(h.c)
      setConnected(true)
      // whatever happened while there was no stream is unknown: refetch what is on screen
      if (missed) {
        missed = false
        apply(CATCH_UP)
      }
    })
    src.addEventListener('change', (e) => {
      const ev = safeParse<LiveEvent>((e as MessageEvent).data)
      if (!ev || typeof ev.b !== 'number' || !Array.isArray(ev.tokens) || !Array.isArray(ev.accounts)) return
      // before the refetches, so they ask for this block's CDN copy
      setLiveBlock(ev.b)
      if (document.visibilityState === 'hidden') missed = true
      else apply(ev)
    })
    src.onerror = () => {
      // our own backoff instead of the browser's fixed retry: a refused stream (503, too many) closes for good anyway
      close()
      missed = true
      if (stopped || retry) return
      const wait = backoff * (0.7 + Math.random() * 0.6)
      backoff = Math.min(BACKOFF_MAX, backoff * 2)
      retry = setTimeout(() => {
        retry = null
        open()
      }, wait)
    }
  }

  const onVisibility = () => {
    if (document.visibilityState === 'hidden') {
      if (!hiddenTimer)
        hiddenTimer = setTimeout(() => {
          hiddenTimer = null
          if (es) missed = true
          close()
        }, HIDDEN_CLOSE_MS)
      return
    }
    if (hiddenTimer) clearTimeout(hiddenTimer)
    hiddenTimer = null
    if (es) {
      if (missed) {
        missed = false
        apply(CATCH_UP)
      }
    } else {
      backoff = BACKOFF_MIN
      if (retry) clearTimeout(retry)
      retry = null
      open()
    }
  }

  document.addEventListener('visibilitychange', onVisibility)
  open()
  return () => {
    stopped = true
    started = null
    document.removeEventListener('visibilitychange', onVisibility)
    if (retry) clearTimeout(retry)
    if (hiddenTimer) clearTimeout(hiddenTimer)
    close()
  }
}

function safeParse<T>(s: unknown): T | null {
  try {
    return typeof s === 'string' ? (JSON.parse(s) as T) : null
  } catch {
    return null
  }
}
