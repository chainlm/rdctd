// Live updates for the site: one shared database poller per process and a Server-Sent Events fan-out (GET /live).
//
// The poller reads Ponder's `_ponder_checkpoint` (the last indexed block, written in the same transaction as that
// block's rows) a few times a second; when it moves, it reads which tokens and accounts the new blocks touched and
// broadcasts one compact event to every connected browser. The cost is one query per tick whatever the number of
// clients, and an idle tick is a one-row read. Nothing here relies on in-process indexing hooks: only on the database,
// so it works the same when the API runs as `ponder serve` on a views schema.
//
// Pure module (no ponder imports) so the event logic and the hub can be tested with node --test.

/** What one event tells the browser. Kept short: it goes to every open tab once per block that changed something. */
export interface LiveEvent {
  /** Block number and timestamp of the newest indexed block. */
  b: number
  t: number
  /** Launch tokens touched since the previous event (lowercase, at most TOKEN_CAP). */
  tokens: string[]
  /** Accounts touched: traders, creator fee recipients of traded tokens, launchers, claimers (at most ACCOUNT_CAP). */
  accounts: string[]
  /** Which kinds of rows changed: global lists and totals key off these. */
  trades: boolean
  launches: boolean
  claims: boolean
  ann: boolean
  /** A list was cut at its cap: treat every token and account as touched. */
  more: boolean
  /** The index went back (chain reorg): refetch everything. */
  reorg: boolean
}

export interface TickRows {
  trades: { token: string; trader: string; fee: string | null }[]
  launches: { token: string; creator: string }[]
  claims: { recipient: string; token: string }[]
  ann: { token: string }[]
}

export const TOKEN_CAP = 50
export const ACCOUNT_CAP = 100
/** Rows each source may return per tick; one more than this means the list was cut (`more`). */
export const ROW_CAP = 200

/** Ponder's checkpoint string: 10 digits block timestamp, 16 chain id, 16 block number, then tx/event positions. */
export function decodeCheckpoint(cp: string | null | undefined): { t: number; b: number } | null {
  if (!cp || cp.length < 42 || !/^\d+$/.test(cp)) return null
  return { t: Number(cp.slice(0, 10)), b: Number(cp.slice(26, 42)) }
}

const isAddr = (a: unknown): a is string => typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a)

/**
 * The event for a move of the checkpoint from `prev` to `cur`, or null when nothing the site shows changed (an empty
 * block). A checkpoint that went back is a reorg: every view refetches.
 */
export function buildEvent(prev: string, cur: string, rows: TickRows | null): LiveEvent | null {
  const at = decodeCheckpoint(cur)
  if (!at) return null
  const base = { b: at.b, t: at.t, tokens: [] as string[], accounts: [] as string[] }
  if (prev && cur < prev) return { ...base, trades: true, launches: true, claims: true, ann: true, more: true, reorg: true }
  if (!rows) return null
  const tokens = new Set<string>()
  const accounts = new Set<string>()
  const addT = (a: unknown) => isAddr(a) && tokens.add(a.toLowerCase())
  const addA = (a: unknown) => isAddr(a) && accounts.add(a.toLowerCase())
  for (const r of rows.trades) {
    addT(r.token)
    addA(r.trader)
    addA(r.fee)
  }
  for (const r of rows.launches) {
    addT(r.token)
    addA(r.creator)
  }
  for (const r of rows.claims) {
    addT(r.token)
    addA(r.recipient)
  }
  for (const r of rows.ann) addT(r.token)
  const cut = [rows.trades, rows.launches, rows.claims, rows.ann].some((l) => l.length > ROW_CAP)
  const more = cut || tokens.size > TOKEN_CAP || accounts.size > ACCOUNT_CAP
  const ev: LiveEvent = {
    ...base,
    tokens: [...tokens].slice(0, TOKEN_CAP),
    accounts: [...accounts].slice(0, ACCOUNT_CAP),
    trades: rows.trades.length > 0,
    launches: rows.launches.length > 0,
    claims: rows.claims.length > 0,
    ann: rows.ann.length > 0,
    more,
    reorg: false,
  }
  return ev.trades || ev.launches || ev.claims || ev.ann ? ev : null
}

// ---------------------------------------------------------------------------
// Poller: one per process
// ---------------------------------------------------------------------------

export interface TickResult {
  /** The latest checkpoint, null before the first block is indexed. */
  cp: string | null
  /** What changed since `prevTs`; only read when `cp` differs from the previous one (null otherwise). */
  rows: TickRows | null
}

export interface Poller {
  stop(): void
  /** The newest indexed block and the block of the last broadcast change (what a new client starts from). */
  head(): { b: number; t: number; c: number } | null
  /** Ticks run so far (for tests and the stats line). */
  ticks(): number
}

export function startPoller(opts: {
  tick: (prevCp: string, prevTs: number) => Promise<TickResult>
  onEvent: (ev: LiveEvent) => void
  intervalMs: number
  onError?: (err: unknown) => void
}): Poller {
  let prev = ''
  let prevTs = 0
  let head: { b: number; t: number; c: number } | null = null
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let n = 0
  let failures = 0
  const loop = async () => {
    if (stopped) return
    n++
    try {
      const { cp, rows } = await opts.tick(prev, prevTs)
      failures = 0
      const at = decodeCheckpoint(cp)
      if (cp && at && cp !== prev) {
        // the first reading only sets the baseline: what happened before this process started is already in every
        // answer it will give
        const ev = prev ? buildEvent(prev, cp, rows) : null
        head = { b: at.b, t: at.t, c: ev ? at.b : (head?.c ?? at.b) }
        prev = cp
        prevTs = at.t
        if (ev) opts.onEvent(ev)
      }
    } catch (err) {
      // the database restarting or a deploy switching schemas: keep the last state, try again a little later
      failures++
      if (failures === 1 || failures % 100 === 0) opts.onError?.(err)
    }
    if (!stopped) {
      timer = setTimeout(loop, failures ? Math.min(10_000, opts.intervalMs * 2 ** Math.min(failures, 5)) : opts.intervalMs)
      timer.unref?.()
    }
  }
  timer = setTimeout(loop, 0)
  timer.unref?.()
  return {
    stop() {
      stopped = true
      if (timer) clearTimeout(timer)
    },
    head: () => head,
    ticks: () => n,
  }
}

// ---------------------------------------------------------------------------
// Hub: the open streams
// ---------------------------------------------------------------------------

const enc = new TextEncoder()

/** One SSE frame. `event` names the type the browser listens for. */
export const frame = (event: string, data: unknown) => enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)

type Client = { ip: string; ctl: ReadableStreamDefaultController<Uint8Array>; closed: boolean }

export interface Hub {
  /** A stream for a new client, or a reason it was refused (too many streams in all or from this address). */
  open(ip: string, hello: Uint8Array, signal?: AbortSignal): ReadableStream<Uint8Array> | 'full' | 'ip'
  /** The same bytes to every client; a client whose queue keeps growing (a stalled reader) is dropped. */
  broadcast(bytes: Uint8Array): void
  size(): number
  ips(): number
  stop(): void
}

export function createHub(opts: { maxClients: number; maxPerIp: number; heartbeatMs: number; maxQueued?: number }): Hub {
  const clients = new Set<Client>()
  const perIp = new Map<string, number>()
  const maxQueued = opts.maxQueued ?? 64
  const drop = (c: Client) => {
    if (c.closed) return
    c.closed = true
    clients.delete(c)
    const n = (perIp.get(c.ip) ?? 1) - 1
    if (n > 0) perIp.set(c.ip, n)
    else perIp.delete(c.ip)
    try {
      c.ctl.close()
    } catch {
      // already closed by the runtime
    }
  }
  const send = (c: Client, bytes: Uint8Array) => {
    if (c.closed) return
    try {
      // desiredSize goes negative by one per chunk the socket has not taken yet
      if ((c.ctl.desiredSize ?? 0) < -maxQueued) return drop(c)
      c.ctl.enqueue(bytes)
    } catch {
      drop(c)
    }
  }
  // Cloudflare closes a stream that sends nothing for 100 s; a comment line every few seconds keeps it open and is
  // ignored by EventSource
  const ping = enc.encode(': hb\n\n')
  const hb = setInterval(() => {
    for (const c of clients) send(c, ping)
  }, opts.heartbeatMs)
  hb.unref?.()
  return {
    open(ip, hello, signal) {
      if (clients.size >= opts.maxClients) return 'full'
      if ((perIp.get(ip) ?? 0) >= opts.maxPerIp) return 'ip'
      let client!: Client
      const stream = new ReadableStream<Uint8Array>({
        start(ctl) {
          client = { ip, ctl, closed: false }
          clients.add(client)
          perIp.set(ip, (perIp.get(ip) ?? 0) + 1)
          // reconnect delay for EventSource's own retry, and the starting point
          ctl.enqueue(enc.encode('retry: 5000\n\n'))
          ctl.enqueue(hello)
        },
        cancel() {
          drop(client)
        },
      })
      signal?.addEventListener('abort', () => drop(client), { once: true })
      return stream
    },
    broadcast(bytes) {
      for (const c of clients) send(c, bytes)
    },
    size: () => clients.size,
    ips: () => perIp.size,
    stop() {
      clearInterval(hb)
      for (const c of [...clients]) drop(c)
    },
  }
}
