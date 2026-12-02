import { Hono, type Context, type Next } from 'hono'
import { db, publicClients } from 'ponder:api'
import schema from 'ponder:schema'
import { and, asc, desc, eq, gt, gte, inArray, lt, or, sql } from 'ponder'
import { createPublicClient, erc20Abi, http, zeroAddress, type Address } from 'viem'
import { aggregatorAbi, clientAddress, ETH_USD_PRICE_FEED, ETH_USD_PRICE_RPC, stateViewAbi } from '@rdctd/sdk'
import { deployment } from '../deployment'
import { ethUsdNow } from '../ethusd'
import { ethPerUnit, priceKindOf, type PriceReader } from '../quotes'
import { createHub, frame, ROW_CAP, startPoller, type Hub, type LiveEvent, type Poller, type TickRows } from './live'

// Public, read-only REST API for the web app (GET only). Deliberately no /sql or /graphql endpoints: arbitrary
// queries from the internet are a cheap way to exhaust the database. Every list is bounded and every input validated.

const app = new Hono()

// CORS: Ponder's own server wraps this app in cors({ origin: '*' }), so every answer carries
// `Access-Control-Allow-Origin: *` and no `Vary: Origin`. That is what a public, uncredentialed API behind a shared CDN
// cache needs: one cached copy serves every origin. There is deliberately no origin allow-list (it could not hold under
// a shared cache, and the data is public anyway).

// Every answer may be cached for as long as this server would cache it itself (ttlFor below): by the browser, and by
// the CDN in front (s-maxage; Cloudflare needs a cache rule that makes this host's JSON eligible,
// deploy/coolify/README.md). With that rule a thousand visitors cost the origin about one request per URL per TTL and
// edge location. Errors and rate-limit answers are never cached. `stale-if-error` lets the CDN answer from its last
// copy for a minute while the origin is briefly down (a deploy restarts the indexer for a few seconds).
// Freshness after a live event (/live below) does not come from short TTLs: the site adds `?b=<block of the last
// change>` to its reads, a new CDN cache key per changed block, shared by every visitor who got the same event.
app.use('*', async (c, next) => {
  await next()
  c.header('x-content-type-options', 'nosniff')
  if (c.req.path === '/live') return // the stream sets its own headers (no-store)
  const ttl = Math.max(1, Math.round(ttlFor(new URL(c.req.url).pathname) / 1000))
  const ok = c.res.status === 200 || c.res.status === 304
  c.header(
    'cache-control',
    ok ? `public, max-age=${ttl}, s-maxage=${ttl}, stale-while-revalidate=${ttl * 5}, stale-if-error=60` : 'no-store',
  )
})

/** How long an answer stays good, by what it is: a price moves in seconds, a policy in days. The site polls each of
 *  these no faster than its TTL. */
function ttlFor(path: string): number {
  if (path === '/prices') return 60_000
  if (path.startsWith('/stats/leaders') || path === '/lag' || path === '/policy' || path === '/quotes' || path === '/tokens/count') return 10_000
  if (path.startsWith('/stats/series') || path.endsWith('/value') || path.endsWith('/holders') || path.endsWith('/announcements') || path.endsWith('/fees')) return 5_000
  if (path === '/stats' || path === '/tokens') return 3_000
  // one token, its trades and its chart, the recent trades: what a trader watches
  return 2_000
}

// Per-IP rate limit (fixed window), applied only to requests that reach the database (cache misses): a cached answer
// costs about as much to send as a 429 does, so limiting those would only refuse visitors who share an address
// (carrier NAT, offices) without saving anything. What it stops is one client making the database work, e.g. by
// varying query strings. The client is Cloudflare's cf-connecting-ip when the request really came from Cloudflare, and
// the connecting address otherwise (clientAddress, @rdctd/sdk): someone going straight at the server's IP cannot pick
// a new address per request.
const WINDOW_MS = 60_000
const MAX_PER_WINDOW = Number(process.env.RATE_LIMIT_PER_MIN) || 1200
// a flood of forged addresses must not grow the table without bound: past this many, the window starts over
const HITS_MAX = 100_000
const hits = new Map<string, { n: number; reset: number }>()
setInterval(() => {
  const now = Date.now()
  for (const [k, v] of hits) if (v.reset < now) hits.delete(k)
}, WINDOW_MS).unref?.()

function limited(c: Context): boolean {
  const ip = clientAddress((h) => c.req.header(h))
  const now = Date.now()
  const h = hits.get(ip)
  if (!h || h.reset < now) {
    if (hits.size >= HITS_MAX) hits.clear()
    hits.set(ip, { n: 1, reset: now + WINDOW_MS })
    return false
  }
  return ++h.n > MAX_PER_WINDOW
}

// Response cache. Every visitor polls the same few lists, so most requests are identical: each distinct request hits
// the database at most once per TTL, and concurrent misses share one query. The key is a canonical form of the request
// (cacheKey): only the query parameters some route reads, first value of each, in a fixed order, addresses lowercased,
// so junk parameters and reordering cannot mint new entries. Bounded by entries and by bytes (a page of 100 tokens
// with sparklines is tens of kB, so entries alone would let varied queries fill the container's memory); least
// recently used first out, after the expired ones, so the few hot lists stay. Each entry carries a weak ETag: a client
// or CDN revalidating an unchanged answer gets a 304 without the body.
type Cached = { at: number; exp: number; status: number; body: string; etag: string }
const cache = new Map<string, Cached>()
const inflight = new Map<string, Promise<Cached>>()
const CACHE_MAX = 5_000
const CACHE_MAX_BYTES = 48 * 1024 * 1024
let cacheBytes = 0

function forget(key: string) {
  const e = cache.get(key)
  if (!e) return
  cacheBytes -= e.body.length
  cache.delete(key)
}
function sweep(now: number) {
  for (const [k, e] of cache) if (e.exp <= now) forget(k)
}
function remember(key: string, e: Cached) {
  forget(key) // re-inserted at the end: Map order is then least recently used first
  if (cache.size >= CACHE_MAX || cacheBytes + e.body.length > CACHE_MAX_BYTES) {
    sweep(e.at)
    for (const k of cache.keys()) {
      if (cache.size < CACHE_MAX && cacheBytes + e.body.length <= CACHE_MAX_BYTES) break
      forget(k)
    }
  }
  cache.set(key, e)
  cacheBytes += e.body.length
}
setInterval(() => sweep(Date.now()), 10_000).unref?.()

/** Every query parameter a route reads; the rest never reach a handler's answer, so they stay out of the key. Values the
 *  handlers treat case-insensitively (addresses, search text) are lowercased; others are kept as sent. */
const KEY_PARAMS = ['before', 'exclude', 'ids', 'interval', 'limit', 'offset', 'protocol', 'q', 'quote', 'range', 'since', 'sort', 'spark', 'trades'] as const
const KEY_FOLD = new Set(['exclude', 'ids', 'q', 'quote'])
function cacheKey(url: URL): string {
  const path = url.pathname.replace(/0x[0-9a-fA-F]{40}/g, (a) => a.toLowerCase())
  const parts: string[] = []
  for (const k of KEY_PARAMS) {
    const v = url.searchParams.get(k)
    if (v !== null) parts.push(`${k}=${encodeURIComponent(KEY_FOLD.has(k) ? v.toLowerCase() : v)}`)
  }
  return parts.length ? `${path}?${parts.join('&')}` : path
}

/** FNV-1a over the body: cheap, computed once per database read, only compared for equality. */
function etagOf(body: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < body.length; i++) h = Math.imul(h ^ body.charCodeAt(i), 0x01000193)
  return `W/"${(h >>> 0).toString(36)}-${body.length.toString(36)}"`
}

// Live eviction: when the poller (below) sees new rows, the answers they change leave this cache at once, so a read
// that follows the event is fresh rather than up to a TTL old. `liveGen` counts the events; an answer whose query
// started before an event that concerns it is sent but not kept (it may predate the change).
let liveGen = 0
const recentEvents: { gen: number; ev: LiveEvent }[] = []
/** Lists and totals every trade or launch moves. Leaders and series are slow aggregates and keep their TTL. */
const LIVE_GLOBAL = new Set(['/stats', '/tokens', '/tokens/count', '/trades/recent'])
const LIVE_KEY = /^\/(tokens|accounts)\/(0x[0-9a-f]{40})(?:\/|$)/
function staleFor(ev: LiveEvent, key: string): boolean {
  const path = key.split('?', 1)[0]!
  const m = LIVE_KEY.exec(path)
  if (m) return ev.more || ev.reorg || (m[1] === 'tokens' ? ev.tokens : ev.accounts).includes(m[2]!)
  return LIVE_GLOBAL.has(path) || (ev.reorg && path !== '/prices')
}
/** Whether an answer computed from a query that started at generation `gen` may still be kept under `key`. */
function keepable(key: string, gen: number): boolean {
  if (gen === liveGen) return true
  if (liveGen - gen > recentEvents.length) return false
  return !recentEvents.some((r) => r.gen > gen && staleFor(r.ev, key))
}
function evictLive(ev: LiveEvent) {
  liveGen++
  recentEvents.push({ gen: liveGen, ev })
  if (recentEvents.length > 32) recentEvents.shift()
  for (const k of [...cache.keys()]) if (staleFor(ev, k)) forget(k)
  // a request arriving now must not join a query that started before the change
  for (const k of [...inflight.keys()]) if (staleFor(ev, k)) inflight.delete(k)
}

app.use('*', async (c, next) => {
  if (c.req.method !== 'GET' || c.req.path === '/live') return next()
  const url = new URL(c.req.url)
  const key = cacheKey(url)
  const send = (e: Cached) => {
    if (e.status === 200 && e.etag && c.req.header('if-none-match') === e.etag) return c.body(null, 304, { etag: e.etag })
    return c.body(e.body, e.status as 200, e.etag ? { 'content-type': 'application/json', etag: e.etag } : { 'content-type': 'application/json' })
  }
  const hit = cache.get(key)
  if (hit && Date.now() < hit.exp) {
    // least recently used goes first: a hit moves to the end
    cache.delete(key)
    cache.set(key, hit)
    return send(hit)
  }
  const running = inflight.get(key)
  if (running) return send(await running)
  if (limited(c)) return c.json({ error: 'rate limited' }, 429)

  let done!: (e: Cached) => void
  const mine = new Promise<Cached>((r) => (done = r))
  inflight.set(key, mine)
  const gen = liveGen
  try {
    await next()
    const at = Date.now()
    const status = c.res.status
    const body = await c.res.clone().text()
    const entry: Cached = { at, exp: at + ttlFor(url.pathname), status, body, etag: status === 200 ? etagOf(body) : '' }
    if (status === 200) {
      if (keepable(key, gen)) remember(key, entry)
      c.header('etag', entry.etag)
    }
    done(entry)
  } catch (err) {
    done({ at: 0, exp: 0, status: 500, body: '{"error":"internal"}', etag: '' })
    throw err
  } finally {
    // a live eviction may have let a newer query take this key meanwhile; that one stays
    if (inflight.get(key) === mine) inflight.delete(key)
  }
})

/** bigint-safe JSON: every bigint is serialized as a decimal string. */
function json(data: unknown) {
  return new Response(JSON.stringify(data, (_, v) => (typeof v === 'bigint' ? v.toString() : v)), {
    headers: { 'content-type': 'application/json' },
  })
}

const isAddr = (a: string) => /^0x[0-9a-fA-F]{40}$/.test(a)
const lower = (a: string) => a.toLowerCase() as Address
const int = (v: string | undefined, def: number, max: number) => {
  const n = Number(v)
  return v !== undefined && Number.isFinite(n) && n >= 0 ? Math.min(Math.floor(n), max) : def
}
const parse = (s: string) => {
  try {
    return JSON.parse(s) as unknown
  } catch {
    return null
  }
}
const nowS = () => Math.floor(Date.now() / 1000)
const WAD = 10n ** 18n
const MAGNITUDE = 2n ** 128n
const INTERVALS = new Set([60, 300, 900, 3600, 14_400, 86_400])

// ---------------------------------------------------------------------------
// 24 h figures, from the 15-minute candles (window = the last 24 h rounded down to a 15-minute bucket)
// ---------------------------------------------------------------------------

const DAY_INTERVAL = 900

function dayFields(now = nowS()) {
  const since = now - 86_400
  const from = since - (since % DAY_INTERVAL)
  const c = schema.candle
  const inWindow = sql`${c.token} = ${schema.token.id} and ${c.interval} = ${DAY_INTERVAL} and ${c.bucket} >= ${from}`
  // price at the start of the window: the close of the last candle before it, else the launch price
  const p0 = sql`coalesce((select ${c.close} from ${c} where ${c.token} = ${schema.token.id} and ${c.interval} = ${DAY_INTERVAL} and ${c.bucket} < ${from} order by ${c.bucket} desc limit 1), ${schema.token.launchPriceWei})`
  const volume24hWei = sql<string>`(select coalesce(sum(${c.volumeWei}), 0) from ${c} where ${inWindow})`
  const volume24hEthWei = sql<string>`(select coalesce(sum(${c.volumeEthWei}), 0) from ${c} where ${inWindow})`
  const trades24h = sql<number>`(select coalesce(sum(${c.trades}), 0)::int from ${c} where ${inWindow})`
  const change24hBps = sql<string>`(case when ${p0} = 0 then 0 else div((${schema.token.priceWei} - ${p0}) * 10000, ${p0}) end)`
  const price24hAgoWei = sql<string>`${p0}`
  const mcap24hAgoWei = sql<string>`div(${p0} * (${schema.token.supply} - ${schema.token.burned}), 1000000000000000000)`
  return { volume24hWei, volume24hEthWei, trades24h, change24hBps, price24hAgoWei, mcap24hAgoWei }
}

type Day = { volume24hWei: unknown; volume24hEthWei: unknown; trades24h: unknown; change24hBps: unknown; price24hAgoWei: unknown; mcap24hAgoWei: unknown }
/** Numeric aggregates come back as strings (or numbers on PGlite); normalize to integer strings. */
const dayOut = (d: Day) => ({
  volume24hWei: String(d.volume24hWei ?? '0').split('.')[0],
  volume24hEthWei: String(d.volume24hEthWei ?? '0').split('.')[0],
  trades24h: Number(d.trades24h ?? 0),
  change24hBps: Number(String(d.change24hBps ?? '0').split('.')[0]),
  price24hAgoWei: String(d.price24hAgoWei ?? '0').split('.')[0],
  mcap24hAgoWei: String(d.mcap24hAgoWei ?? '0').split('.')[0],
})

const TOKEN_META = {
  id: schema.token.id,
  name: schema.token.name,
  symbol: schema.token.symbol,
  contractURI: schema.token.contractURI,
  metadata: schema.token.metadata,
  quote: schema.token.quote,
  quoteSymbol: schema.token.quoteSymbol,
  quoteDecimals: schema.token.quoteDecimals,
  priceWei: schema.token.priceWei,
} as const

// ---------------------------------------------------------------------------
// Status, prices, protocol
// ---------------------------------------------------------------------------

/**
 * How far the index trails the chain: the last indexed block (Ponder's own /status) against the chain head read
 * through the RPC, plus the newest trade. Ponder's built-in /health and /ready stay as they are.
 *
 * Which index answers: on the server the public API is `ponder serve` on the views schema `rdctd_live`, whose views
 * point at the live indexer slot's schema `rdctd_<slot>_<indexing id>` (deploy/coolify/README.md); an indexer
 * process reads its own schema. `schema`, `slot` and `indexing` name that schema, so the deploy workflow can tell
 * which slot is live and when a new one has taken over. `build` and `source` are the image of the process answering.
 */
const SLOT_SCHEMA = /^rdctd_(?:(blue|green)_)?([0-9a-f]{12})$/
app.get('/lag', async (c) => {
  const now = nowS()
  const [status, head, [last], live] = await Promise.all([
    fetch(`http://127.0.0.1:${process.env.PORT ?? 42069}/status`)
      .then((r) => (r.ok ? (r.json() as Promise<Record<string, { id: number; block: { number: number; timestamp: number } }>>) : null))
      .catch(() => null),
    Object.values(publicClients)[0]
      ?.getBlock({ blockTag: 'latest' })
      .then((b) => ({ number: Number(b.number), timestamp: Number(b.timestamp) }))
      .catch(() => null) ?? Promise.resolve(null),
    db.select({ timestamp: schema.trade.timestamp }).from(schema.trade).orderBy(desc(schema.trade.timestamp)).limit(1),
    // the schema behind the views (pg_depend: a view's rewrite rule depends on the table it reads), else our own
    db
      .execute(sql`select coalesce((
          select tn.nspname from pg_class v
          join pg_namespace vn on vn.oid = v.relnamespace
          join pg_rewrite r on r.ev_class = v.oid
          join pg_depend d on d.objid = r.oid and d.classid = 'pg_rewrite'::regclass and d.refclassid = 'pg_class'::regclass
          join pg_class t on t.oid = d.refobjid and t.oid <> v.oid
          join pg_namespace tn on tn.oid = t.relnamespace
          where vn.nspname = current_schema() and v.relname = '_ponder_meta' and v.relkind = 'v'
          limit 1), current_schema()) as schema`)
      .then((r) => String((r as unknown as { rows: { schema: string }[] }).rows[0]?.schema ?? ''))
      .catch(() => ''),
  ])
  const indexed = status ? Object.values(status)[0]?.block ?? null : null
  const m = SLOT_SCHEMA.exec(live)
  const body = {
    now,
    indexed,
    head,
    lagSeconds: indexed && head ? Math.max(0, head.timestamp - indexed.timestamp) : null,
    lagBlocks: indexed && head ? Math.max(0, head.number - indexed.number) : null,
    lastTradeAt: last?.timestamp ?? null,
    /** The commit and the source hash this process was built from (the deploy workflow waits for its own source). */
    build: process.env.BUILD_ID ?? null,
    source: process.env.SOURCE_ID ?? null,
    /** The schema the data comes from, and the indexer slot and indexing id it belongs to (null for other names). */
    schema: live || null,
    slot: m?.[1] ?? null,
    indexing: m?.[2] ?? null,
  }
  return c.json(body, indexed ? 200 : 503)
})

/** ETH/USD from Chainlink on Ethereum mainnet, read here once a minute so browsers never call that RPC. */
const priceClient = createPublicClient({ transport: http(ETH_USD_PRICE_RPC) })
let lastPrice: { ethUsd: number; at: number } | null = null
app.get('/prices', async (c) => {
  try {
    const [, answer] = await priceClient.readContract({ address: ETH_USD_PRICE_FEED, abi: aggregatorAbi, functionName: 'latestRoundData' })
    lastPrice = { ethUsd: Number(answer) / 1e8, at: nowS() }
  } catch {
    // keep the last good reading; a stale price beats none
  }
  return lastPrice ? c.json(lastPrice) : c.json({ error: 'price unavailable' }, 503)
})

app.get('/stats', async () => {
  const [p] = await db.select().from(schema.protocol).where(eq(schema.protocol.id, 'global'))
  return json(p ?? null)
})

/** ?interval=3600|86400 &since=unix: protocol activity per bucket, oldest first. */
app.get('/stats/series', async (c) => {
  const interval = int(c.req.query('interval'), 3_600, 86_400)
  if (interval !== 3_600 && interval !== 86_400) return c.json({ error: 'bad interval' }, 400)
  const since = int(c.req.query('since'), 0, 2 ** 32)
  const rows = await db
    .select()
    .from(schema.statBucket)
    .where(and(eq(schema.statBucket.interval, interval), gte(schema.statBucket.bucket, since)))
    .orderBy(asc(schema.statBucket.bucket))
    .limit(2_000)
  return json(rows)
})

/** ?since=unix: top tokens and traders by ETH-equivalent volume since then; top creators by creator fees (all time). */
app.get('/stats/leaders', async (c) => {
  const since = int(c.req.query('since'), 0, 2 ** 32)
  const vol = sql<string>`sum(${schema.trade.ethValue})::text`
  const n = sql<number>`count(*)::int`
  const [topTokens, traders, creators] = await Promise.all([
    db
      .select({ token: schema.trade.token, volumeWei: vol, trades: n })
      .from(schema.trade)
      .where(gte(schema.trade.timestamp, since))
      .groupBy(schema.trade.token)
      .orderBy(desc(sql`sum(${schema.trade.ethValue})`))
      .limit(10),
    db
      .select({ account: schema.trade.trader, volumeWei: vol, trades: n })
      .from(schema.trade)
      .where(gte(schema.trade.timestamp, since))
      .groupBy(schema.trade.trader)
      .orderBy(desc(sql`sum(${schema.trade.ethValue})`))
      .limit(10),
    db
      .select({ account: schema.token.creator, earnedEthWei: sql<string>`sum(${schema.token.creatorEarnedEthWei})::text`, tokens: n })
      .from(schema.token)
      .groupBy(schema.token.creator)
      .orderBy(desc(sql`sum(${schema.token.creatorEarnedEthWei})`))
      .limit(10),
  ])
  const ids = topTokens.map((t) => t.token)
  const meta = ids.length
    ? await db.select({ ...TOKEN_META, marketCapWei: schema.token.marketCapWei }).from(schema.token).where(inArray(schema.token.id, ids))
    : []
  const byId = new Map(meta.map((m) => [m.id, m]))
  return json({
    tokens: topTokens.flatMap((t) => (byId.has(t.token) ? [{ ...byId.get(t.token)!, volumeWei: t.volumeWei, trades: t.trades }] : [])),
    traders,
    creators,
  })
})

/** The pricing reader for the API: the same rules as the handlers (src/quotes.ts), on the latest index and block. */
async function apiPriceReader(): Promise<{ chainId: number; reader: PriceReader }> {
  const client = Object.values(publicClients)[0]
  const chainId = client ? await client.getChainId() : 0
  const d = deployment(chainId)
  return {
    chainId,
    reader: {
      weth: d.weth,
      stateView: d.stateView,
      async launch(token) {
        const [t] = await db.select({ priceWei: schema.token.priceWei, quote: schema.token.quote }).from(schema.token).where(eq(schema.token.id, token))
        return t ?? null
      },
      async decimals(asset) {
        if (asset.toLowerCase() === zeroAddress) return 18
        const [q] = await db.select({ decimals: schema.quoteAsset.decimals }).from(schema.quoteAsset).where(eq(schema.quoteAsset.id, asset))
        if (q) return q.decimals
        const [t] = await db.select({ id: schema.token.id }).from(schema.token).where(eq(schema.token.id, asset))
        if (t || !client) return 18
        return Number(await client.readContract({ abi: erc20Abi, address: asset, functionName: 'decimals' }).catch(() => 18))
      },
      async sqrtPriceX96(stateView, poolId) {
        if (!client || stateView === zeroAddress) return 0n
        const r = await client.readContract({ abi: stateViewAbi, address: stateView, functionName: 'getSlot0', args: [poolId] }).catch(() => null)
        return r ? r[0] : 0n
      },
      ethUsd: ethUsdNow,
    },
  }
}

/** Quote assets the factory has seen (0x0 = ETH), with their opening tick, their ETH price per whole unit
 *  (`ethPerUnitWei`, "0" when the asset has no price source yet) and how that price is found (`priceKind`: eth, usd,
 *  fixed, v4pool, launch or none; see src/quotes.ts). */
app.get('/quotes', async () => {
  const rows = await db.select().from(schema.quoteAsset).orderBy(asc(schema.quoteAsset.updatedAt))
  const { chainId, reader } = await apiPriceReader()
  const priced = await Promise.all(
    rows.map(async (r) => ({
      ...r,
      ethPerUnitWei: await ethPerUnit(chainId, reader, r.id).catch(() => 0n),
      priceKind: await priceKindOf(chainId, reader, r.id).catch(() => 'none' as const),
    })),
  )
  return json(priced)
})

async function currentPolicy() {
  const [p] = await db.select().from(schema.policy).where(eq(schema.policy.id, 'current'))
  return p ? { ...p, taxPolicy: parse(p.taxPolicy), bandTemplate: parse(p.bandTemplate) } : null
}

/** The factory's current settings: tax policy, supply, tick spacing, launch fee, creation switch, bands. */
app.get('/policy', async () => json(await currentPolicy()))

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

/**
 * ?sort=new|mcap|volume|volume24h|change24h|active &quote=<asset> &q=search &ids=a,b &exclude=a,b &limit &offset
 * &spark=1 adds `spark`: the token's hourly closing prices of its last 24 traded hours within the past week.
 * Every row carries volume24hWei, volume24hEthWei, trades24h, change24hBps, price24hAgoWei, mcap24hAgoWei.
 */
/** The filters /tokens and /tokens/count share: search text, pair, and tokens to leave out (a list that pins one
 *  token in front asks for the rest without it, so its pages stay whole). */
function tokenFilters(c: Context) {
  const quote = c.req.query('quote')
  const q = c.req.query('q')?.trim().slice(0, 64)
  const exclude = (c.req.query('exclude') ?? '').split(',').map((x) => x.trim()).filter(isAddr).slice(0, 10)
  if (quote && !isAddr(quote)) return null
  return [
    q
      ? sql`(${schema.token.name} ilike ${'%' + q.replace(/[%_\\]/g, '\\$&') + '%'} or ${schema.token.symbol} ilike ${'%' + q.replace(/[%_\\]/g, '\\$&') + '%'} or ${schema.token.id} = ${q.toLowerCase()})`
      : undefined,
    quote ? eq(schema.token.quote, lower(quote)) : undefined,
    exclude.length ? sql`${schema.token.id} not in (${sql.join(exclude.map((x) => sql`${lower(x)}`), sql`, `)})` : undefined,
  ].filter((x): x is NonNullable<typeof x> => !!x)
}

/** How many tokens a list has in all, for its page numbers: ?quote &q &exclude as in /tokens. */
app.get('/tokens/count', async (c) => {
  const conds = tokenFilters(c)
  if (!conds) return c.json({ error: 'bad quote' }, 400)
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(schema.token)
    .where(conds.length ? and(...conds) : undefined)
  return json({ count: row?.count ?? 0 })
})

app.get('/tokens', async (c) => {
  const sortKey = c.req.query('sort') ?? 'new'
  const ids = (c.req.query('ids') ?? '').split(',').map((x) => x.trim()).filter(isAddr).slice(0, 100)
  const limit = int(c.req.query('limit'), 60, 100)
  const offset = int(c.req.query('offset'), 0, 10_000)
  const filters = tokenFilters(c)
  if (!filters) return c.json({ error: 'bad quote' }, 400)
  const day = dayFields()
  const SORTS: Record<string, ReturnType<typeof desc>> = {
    new: desc(schema.token.launchedAt),
    // ranked by ETH equivalent so tokens priced in different assets compare
    mcap: desc(schema.token.marketCapEthWei),
    volume: desc(schema.token.volumeEthWei),
    volume24h: desc(day.volume24hEthWei),
    change24h: desc(day.change24hBps),
    active: sql`${schema.token.lastTradeAt} desc nulls last`,
  }
  const order = SORTS[sortKey]
  if (!order) return c.json({ error: 'bad sort' }, 400)
  const conds = [...filters, ...(ids.length ? [inArray(schema.token.id, ids.map(lower))] : [])]
  const rows = await db
    .select({ token: schema.token, ...day })
    .from(schema.token)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(order, desc(schema.token.launchedAt))
    .limit(limit)
    .offset(offset)
  const out = rows.map((r) => ({ ...r.token, ...dayOut(r) }))
  if (c.req.query('spark') !== '1' || !out.length) return json(out)
  const since = nowS() - 7 * 86_400
  const candles = await db
    .select({ token: schema.candle.token, bucket: schema.candle.bucket, open: schema.candle.open, close: schema.candle.close })
    .from(schema.candle)
    .where(and(inArray(schema.candle.token, out.map((r) => r.id)), eq(schema.candle.interval, 3_600), gte(schema.candle.bucket, since)))
    .orderBy(asc(schema.candle.bucket))
    .limit(20_000)
  const byToken = new Map<string, { open: bigint; close: bigint }[]>()
  for (const k of candles) byToken.set(k.token, [...(byToken.get(k.token) ?? []), k])
  const sparkOf = (r: (typeof out)[number]) => {
    const arr = (byToken.get(r.id) ?? []).slice(-24)
    if (arr.length >= 2) return arr.map((k) => k.close.toString())
    if (arr.length === 1) return [arr[0]!.open.toString(), arr[0]!.close.toString()]
    return [r.priceWei.toString(), r.priceWei.toString()]
  }
  return json(out.map((r) => ({ ...r, spark: sparkOf(r) })))
})

/** One token: its row (with the 24 h fields), pool state, fee slots, dividend tracker and the current policy. */
app.get('/tokens/:address', async (c) => {
  const a = c.req.param('address')
  if (!isAddr(a)) return c.json({ error: 'bad address' }, 400)
  const [row] = await db.select({ token: schema.token, ...dayFields() }).from(schema.token).where(eq(schema.token.id, lower(a)))
  if (!row) return c.notFound()
  const t = row.token
  const [[pool], feeSlots, [dividend], policy] = await Promise.all([
    db.select().from(schema.pool).where(eq(schema.pool.id, t.poolId)),
    db.select().from(schema.feeSlot).where(eq(schema.feeSlot.poolId, t.poolId)).orderBy(asc(schema.feeSlot.index)),
    t.dividend ? db.select().from(schema.dividend).where(eq(schema.dividend.id, t.dividend)) : Promise.resolve([]),
    currentPolicy(),
  ])
  return json({
    token: { ...t, metadata: parse(t.metadata) ?? {}, ...dayOut(row) },
    pool: pool ? { sqrtPriceX96: pool.sqrtPriceX96, tick: pool.tick, seeded: pool.seeded, currency0: pool.currency0, currency1: pool.currency1 } : null,
    feeSlots,
    dividend: dividend ?? null,
    policy,
  })
})

/** ?limit= &before=<unix>: trades newest first; `before` pages further back. */
app.get('/tokens/:address/trades', async (c) => {
  const a = c.req.param('address')
  if (!isAddr(a)) return c.json({ error: 'bad address' }, 400)
  const before = int(c.req.query('before'), 0, 2 ** 32)
  const rows = await db
    .select()
    .from(schema.trade)
    .where(and(eq(schema.trade.token, lower(a)), before ? lt(schema.trade.timestamp, before) : undefined))
    .orderBy(desc(schema.trade.timestamp), desc(schema.trade.logIndex))
    .limit(int(c.req.query('limit'), 50, 100))
  return json(rows)
})

/** ?interval=60|300|900|3600|14400|86400 &since=unix */
app.get('/tokens/:address/candles', async (c) => {
  const a = c.req.param('address')
  if (!isAddr(a)) return c.json({ error: 'bad address' }, 400)
  const interval = int(c.req.query('interval'), 300, 86_400)
  if (!INTERVALS.has(interval)) return c.json({ error: 'bad interval' }, 400)
  const since = int(c.req.query('since'), 0, 2 ** 32)
  const rows = await db
    .select()
    .from(schema.candle)
    .where(and(eq(schema.candle.token, lower(a)), eq(schema.candle.interval, interval), gte(schema.candle.bucket, since)))
    .orderBy(asc(schema.candle.bucket))
    .limit(1500)
  return json(rows)
})

/** Top 100 holders; &protocol=1 also lists protocol accounts (pool manager, hook, escrow, …; flagged `excluded`). */
app.get('/tokens/:address/holders', async (c) => {
  const a = c.req.param('address')
  if (!isAddr(a)) return c.json({ error: 'bad address' }, 400)
  const all = c.req.query('protocol') === '1'
  const rows = await db
    .select()
    .from(schema.holder)
    .where(and(eq(schema.holder.token, lower(a)), gt(schema.holder.balance, 0n), all ? undefined : eq(schema.holder.excluded, false)))
    .orderBy(desc(schema.holder.balance))
    .limit(100)
  return json(rows)
})

app.get('/tokens/:address/announcements', async (c) => {
  const a = c.req.param('address')
  if (!isAddr(a)) return c.json({ error: 'bad address' }, 400)
  const rows = await db
    .select()
    .from(schema.announcement)
    .where(eq(schema.announcement.token, lower(a)))
    .orderBy(desc(schema.announcement.timestamp))
    .limit(int(c.req.query('limit'), 50, 200))
  return json(rows)
})

/** Tax booked per recipient for this token (credited / claimed in the quote asset), plus fee totals and slots. */
app.get('/tokens/:address/fees', async (c) => {
  const a = c.req.param('address')
  if (!isAddr(a)) return c.json({ error: 'bad address' }, 400)
  const [t] = await db.select().from(schema.token).where(eq(schema.token.id, lower(a)))
  if (!t) return c.notFound()
  const [recipients, feeSlots] = await Promise.all([
    db.select().from(schema.escrowCredit).where(eq(schema.escrowCredit.token, t.id)).orderBy(desc(schema.escrowCredit.creditedWei)).limit(200),
    db.select().from(schema.feeSlot).where(eq(schema.feeSlot.poolId, t.poolId)).orderBy(asc(schema.feeSlot.index)),
  ])
  return json({
    totals: {
      feesWei: t.feesWei,
      protocolFeesWei: t.protocolFeesWei,
      creatorFeesWei: t.creatorFeesWei,
      dividendFeesWei: t.dividendFeesWei,
      integratorFeesWei: t.integratorFeesWei,
      antiSnipeFeesWei: t.antiSnipeFeesWei,
      dividendRedirectedWei: t.dividendRedirectedWei,
      burnTaxed: t.burnTaxed,
    },
    quote: { address: t.quote, symbol: t.quoteSymbol, decimals: t.quoteDecimals },
    recipients,
    feeSlots,
  })
})

/** ?limit= &before=<unix>: wraps into and unwraps out of the confidential layer, newest first. */
app.get('/tokens/:address/shield', async (c) => {
  const a = c.req.param('address')
  if (!isAddr(a)) return c.json({ error: 'bad address' }, 400)
  const before = int(c.req.query('before'), 0, 2 ** 32)
  const rows = await db
    .select()
    .from(schema.shieldEvent)
    .where(and(eq(schema.shieldEvent.token, lower(a)), before ? lt(schema.shieldEvent.timestamp, before) : undefined))
    .orderBy(desc(schema.shieldEvent.timestamp), desc(schema.shieldEvent.id))
    .limit(int(c.req.query('limit'), 50, 100))
  return json(rows)
})

/** Latest wraps and unwraps across every token. */
app.get('/shield/recent', async (c) => {
  const rows = await db
    .select({ event: schema.shieldEvent, ...TOKEN_META })
    .from(schema.shieldEvent)
    .innerJoin(schema.token, eq(schema.token.id, schema.shieldEvent.token))
    .orderBy(desc(schema.shieldEvent.timestamp), desc(schema.shieldEvent.id))
    .limit(int(c.req.query('limit'), 30, 50))
  return json(rows)
})

/** Latest trades across every token, for the live ticker. */
app.get('/trades/recent', async (c) => {
  const rows = await db
    .select({ trade: schema.trade, ...TOKEN_META })
    .from(schema.trade)
    .innerJoin(schema.token, eq(schema.token.id, schema.trade.token))
    .orderBy(desc(schema.trade.timestamp), desc(schema.trade.id))
    .limit(int(c.req.query('limit'), 30, 50))
  return json(rows)
})

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

const unrealized = (held: bigint, cost: bigint, price: bigint) => (held * price) / WAD - cost

/**
 * One wallet: what it holds (with its position and unrealized PnL), positions it closed, its latest trades, the
 * tokens it launched / holds creator rights for / receives creator fees for, its escrow balances per currency (with
 * the per-token breakdown), its dividend positions with what each tracker owes it now, and lifetime trading totals.
 */
app.get('/accounts/:address', async (c) => {
  const a = c.req.param('address')
  if (!isAddr(a)) return c.json({ error: 'bad address' }, 400)
  const account = lower(a)
  const [holdings, positions, trades, launches, [traderRow], balances, credits, dividends] = await Promise.all([
    db
      .select({ holder: schema.holder, token: schema.token })
      .from(schema.holder)
      .innerJoin(schema.token, eq(schema.token.id, schema.holder.token))
      .where(and(eq(schema.holder.account, account), gt(schema.holder.balance, 0n)))
      .limit(200),
    db.select().from(schema.position).where(eq(schema.position.account, account)).limit(500),
    db
      .select({ trade: schema.trade, ...TOKEN_META })
      .from(schema.trade)
      .innerJoin(schema.token, eq(schema.token.id, schema.trade.token))
      .where(and(eq(schema.trade.trader, account)))
      .orderBy(desc(schema.trade.timestamp), desc(schema.trade.id))
      .limit(int(c.req.query('trades'), 50, 200)),
    db
      .select()
      .from(schema.token)
      .where(or(eq(schema.token.creatorOriginal, account), eq(schema.token.creator, account), eq(schema.token.creatorFeeRecipient, account)))
      .orderBy(desc(schema.token.launchedAt))
      .limit(200),
    db.select().from(schema.trader).where(eq(schema.trader.id, account)),
    db.select().from(schema.escrowBalance).where(eq(schema.escrowBalance.recipient, account)).limit(100),
    db
      .select({ credit: schema.escrowCredit, symbol: schema.token.symbol, name: schema.token.name })
      .from(schema.escrowCredit)
      .innerJoin(schema.token, eq(schema.token.id, schema.escrowCredit.token))
      .where(eq(schema.escrowCredit.recipient, account))
      .limit(500),
    db
      .select({ holder: schema.dividendHolder, dividend: schema.dividend, ...TOKEN_META })
      .from(schema.dividendHolder)
      .innerJoin(schema.dividend, eq(schema.dividend.id, schema.dividendHolder.dividend))
      .innerJoin(schema.token, eq(schema.token.id, schema.dividendHolder.token))
      .where(eq(schema.dividendHolder.holder, account))
      .limit(200),
  ])
  const held = new Set(holdings.map((h) => h.holder.token))
  const closedIds = positions.filter((p) => !held.has(p.token)).map((p) => p.token)
  const closedMeta = closedIds.length ? await db.select(TOKEN_META).from(schema.token).where(inArray(schema.token.id, closedIds.slice(0, 100))) : []
  const metaById = new Map(closedMeta.map((m) => [m.id, m]))
  const posById = new Map(positions.map((p) => [p.token, p]))
  const firstTrade = traderRow?.firstTradeAt
  const firstLaunch = launches.filter((t) => t.creatorOriginal === account).map((t) => t.launchedAt)
  return json({
    holdings: holdings.map((h) => {
      const position = posById.get(h.holder.token) ?? null
      return { ...h, position, unrealizedWei: position ? unrealized(position.held, position.costWei, h.token.priceWei) : null }
    }),
    closed: positions.filter((p) => !held.has(p.token) && metaById.has(p.token)).map((p) => ({ position: p, token: metaById.get(p.token)! })),
    trades,
    launches,
    /** Claimable now per currency (FeeEscrow.owed), and which launches it came from. */
    escrow: balances.map((b) => ({
      ...b,
      tokens: credits.filter((x) => x.credit.currency === b.currency).map((x) => ({ ...x.credit, symbol: x.symbol, name: x.name })),
    })),
    dividends: dividends.map((d) => {
      const accrued = (d.holder.share * d.dividend.magnifiedPerShare) / MAGNITUDE
      const claimable = d.holder.pending + (accrued > d.holder.rewardDebt ? accrued - d.holder.rewardDebt : 0n)
      const { holder, dividend, ...token } = d
      return { ...holder, claimableWei: holder.excluded ? 0n : claimable, totalShares: dividend.totalShares, token }
    }),
    trader: traderRow ?? null,
    firstSeenAt: [firstTrade, ...firstLaunch].filter((x): x is number => x !== undefined).sort((x, y) => x - y)[0] ?? null,
  })
})

const VALUE_RANGES = { '7d': { days: 7, interval: 3_600 }, '30d': { days: 30, interval: 86_400 }, '90d': { days: 90, interval: 86_400 }, all: { days: 0, interval: 86_400 } } as const

/**
 * ?range=7d|30d|90d|all: what the wallet's launch tokens were worth at the end of each bucket, per quote asset.
 * Balances are walked back from today's through the wallet's trades, priced at each token's candle close; tokens
 * that moved by plain transfer are valued at today's balance throughout.
 */
app.get('/accounts/:address/value', async (c) => {
  const a = c.req.param('address')
  if (!isAddr(a)) return c.json({ error: 'bad address' }, 400)
  const account = lower(a)
  const rangeKey = c.req.query('range') ?? '7d'
  // own keys only: `__proto__` or `toString` must not pass as a range
  if (!Object.hasOwn(VALUE_RANGES, rangeKey)) return c.json({ error: 'bad range' }, 400)
  const range = VALUE_RANGES[rangeKey as keyof typeof VALUE_RANGES]
  const { interval } = range
  const now = nowS()
  const last = now - (now % interval)
  const [[traderRow], created] = await Promise.all([
    db.select({ firstTradeAt: schema.trader.firstTradeAt }).from(schema.trader).where(eq(schema.trader.id, account)),
    db.select({ launchedAt: schema.token.launchedAt }).from(schema.token).where(eq(schema.token.creatorOriginal, account)).limit(200),
  ])
  const firstSeen = Math.min(traderRow?.firstTradeAt ?? now, ...created.map((t) => t.launchedAt))
  const since = range.days ? last - range.days * 86_400 : firstSeen - (firstSeen % interval)
  const start = Math.max(since, firstSeen - (firstSeen % interval))

  const [holdings, mine] = await Promise.all([
    db
      .select({ token: schema.holder.token, balance: schema.holder.balance })
      .from(schema.holder)
      .where(and(eq(schema.holder.account, account), gt(schema.holder.balance, 0n), eq(schema.holder.excluded, false)))
      .limit(100),
    db
      .select({ token: schema.trade.token, isBuy: schema.trade.isBuy, tokenAmount: schema.trade.tokenAmount, timestamp: schema.trade.timestamp })
      .from(schema.trade)
      .where(and(eq(schema.trade.trader, account), gte(schema.trade.timestamp, start)))
      .orderBy(desc(schema.trade.timestamp))
      .limit(5_000),
  ])
  const ids = [...new Set<Address>([...holdings.map((h) => h.token), ...mine.map((t) => t.token)])].slice(0, 100)
  if (!ids.length) return json({ interval, start, buckets: [], quotes: [] })
  const [candles, quoteRows] = await Promise.all([
    db
      .select({ token: schema.candle.token, bucket: schema.candle.bucket, open: schema.candle.open, close: schema.candle.close })
      .from(schema.candle)
      .where(and(inArray(schema.candle.token, ids), eq(schema.candle.interval, interval), gte(schema.candle.bucket, start - interval)))
      .orderBy(asc(schema.candle.bucket))
      .limit(50_000),
    db
      .select({ id: schema.token.id, quote: schema.token.quote, quoteSymbol: schema.token.quoteSymbol, quoteDecimals: schema.token.quoteDecimals, launchedAt: schema.token.launchedAt, launchPriceWei: schema.token.launchPriceWei })
      .from(schema.token)
      .where(inArray(schema.token.id, ids)),
  ])
  const quoteOf = new Map(quoteRows.map((q) => [q.id, q]))
  const byToken = new Map<Address, { bucket: number; open: bigint; close: bigint }[]>()
  for (const k of candles) {
    const arr = byToken.get(k.token) ?? []
    arr.push(k)
    byToken.set(k.token, arr)
  }
  // price of a token at the end of bucket b: the close of its last candle at or before b; before its first candle,
  // its launch price once it exists
  const cursor = new Map<Address, number>()
  const priceAt = (token: Address, b: number) => {
    const meta = quoteOf.get(token)
    const launched = (meta?.launchedAt ?? Infinity) <= b + interval
    const arr = byToken.get(token)
    if (!arr?.length) return launched ? (meta?.launchPriceWei ?? 0n) : 0n
    let i = cursor.get(token) ?? arr.length - 1
    while (i >= 0 && arr[i]!.bucket > b) i--
    cursor.set(token, i)
    if (i < 0) return launched ? arr[0]!.open : 0n
    return arr[i]!.close
  }
  const balance = new Map<Address, bigint>(holdings.map((h) => [h.token, h.balance]))
  const buckets: { t: number; values: Record<string, string> }[] = []
  let ti = 0 // trades are newest first
  for (let b = last; b >= start; b -= interval) {
    const values: Record<string, bigint> = {}
    for (const token of ids) {
      const bal = balance.get(token) ?? 0n
      if (bal <= 0n) continue
      const q = quoteOf.get(token)?.quote ?? zeroAddress
      values[q] = (values[q] ?? 0n) + (bal * priceAt(token, b)) / WAD
    }
    buckets.push({ t: b, values: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.toString()])) })
    // undo the trades that happened in this bucket to get the balances at its start
    while (ti < mine.length && mine[ti]!.timestamp >= b) {
      const t = mine[ti++]!
      balance.set(t.token, (balance.get(t.token) ?? 0n) + (t.isBuy ? -t.tokenAmount : t.tokenAmount))
    }
  }
  buckets.reverse()
  const quotes = [...new Map(quoteRows.map((q) => [q.quote, { address: q.quote, symbol: q.quoteSymbol, decimals: q.quoteDecimals }])).values()]
  return json({ interval, start, buckets, quotes })
})

// ---------------------------------------------------------------------------
// Live updates (Server-Sent Events), src/api/live.ts
// ---------------------------------------------------------------------------

/**
 * One statement per tick, whatever the number of clients. The checkpoint is a one-row read; the four lists below it
 * run only when the checkpoint moved (CASE skips the sub-select otherwise) and each reads an index range
 * (trade.timestamp, token.launchedAt) or a small table (escrow_credit, announcement) since the previous block's
 * timestamp. `_ponder_checkpoint` is unqualified like Ponder's own /status: the API's search path is its schema (or
 * the views schema under `ponder serve`, which has the same view).
 */
const LIMIT = sql.raw(String(ROW_CAP + 1))
async function liveTick(prevCp: string, prevTs: number) {
  const tr = schema.trade
  const tk = schema.token
  const ec = schema.escrowCredit
  const an = schema.announcement
  const agg = (q: ReturnType<typeof sql>) => sql`(select coalesce(json_agg(x), '[]'::json) from (${q}) x)`
  const res = (await db.execute(sql`
    select c.cp, case when c.cp is distinct from ${prevCp} then json_build_object(
      'trades', ${agg(sql`select ${tr.token} as token, ${tr.trader} as trader, ${tk.creatorFeeRecipient} as fee from ${tr} left join ${tk} on ${tk.id} = ${tr.token} where ${tr.timestamp} > ${prevTs} order by ${tr.timestamp} desc limit ${LIMIT}`)},
      'launches', ${agg(sql`select ${tk.id} as token, ${tk.creatorOriginal} as creator from ${tk} where ${tk.launchedAt} > ${prevTs} order by ${tk.launchedAt} desc limit ${LIMIT}`)},
      'claims', ${agg(sql`select ${ec.recipient} as recipient, ${ec.token} as token from ${ec} where ${ec.lastClaimAt} > ${prevTs} limit ${LIMIT}`)},
      'ann', ${agg(sql`select ${an.token} as token from ${an} where ${an.timestamp} > ${prevTs} limit ${LIMIT}`)}
    ) end as d
    from (select max(latest_checkpoint) as cp from _ponder_checkpoint) c
  `)) as unknown as { rows: { cp: string | null; d: TickRows | string | null }[] }
  const row = res.rows[0]
  const d = typeof row?.d === 'string' ? (JSON.parse(row.d) as TickRows) : (row?.d ?? null)
  return { cp: row?.cp ?? null, rows: d }
}

const LIVE_TICK_MS = Math.max(100, Number(process.env.LIVE_TICK_MS) || 300)
// Ponder dev reloads this module on every edit: the previous copy's poller and streams are stopped first.
type LiveState = { poller: Poller; hub: Hub }
const g = globalThis as typeof globalThis & { __rdctdLive?: LiveState }
g.__rdctdLive?.poller.stop()
g.__rdctdLive?.hub.stop()
const hub = createHub({
  maxClients: Number(process.env.LIVE_MAX_CLIENTS) || 2_000,
  maxPerIp: Number(process.env.LIVE_MAX_PER_IP) || 8,
  heartbeatMs: 15_000,
})
const poller = startPoller({
  tick: liveTick,
  intervalMs: LIVE_TICK_MS,
  onEvent: (ev) => {
    evictLive(ev)
    hub.broadcast(frame('change', ev))
  },
  onError: (err) => console.warn(`live: tick failed (${err instanceof Error ? err.message : String(err)})`),
})
g.__rdctdLive = { poller, hub }

/**
 * GET /live: a Server-Sent Events stream. First `hello` ({ b, t, c }: newest indexed block, its time, and the block of
 * the last change, which the site uses as its cache-busting `?b=`), then one `change` event per block that touched
 * something (LiveEvent in src/api/live.ts), and a comment every 15 s. Streams are capped in all (LIVE_MAX_CLIENTS) and
 * per client address (LIVE_MAX_PER_IP); opening one counts against the per-client rate limit like a database read.
 */
app.get('/live', (c) => {
  const noStore = { 'cache-control': 'no-store' }
  if (limited(c)) return c.json({ error: 'rate limited' }, 429, noStore)
  const ip = clientAddress((h) => c.req.header(h))
  const hello = frame('hello', poller.head() ?? { b: 0, t: 0, c: 0 })
  const stream = hub.open(ip, hello, c.req.raw.signal)
  if (stream === 'full' || stream === 'ip') return c.json({ error: 'too many streams' }, 503, { ...noStore, 'retry-after': '30' })
  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      // no-transform keeps proxies from compressing (and so buffering) the stream
      'cache-control': 'no-store, no-transform',
      'x-accel-buffering': 'no',
    },
  })
})

export default app
