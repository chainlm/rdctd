import assert from 'node:assert/strict'
import { test } from 'node:test'
import { indexerQuotes, parseQuoteRow, quoteUsd, type IndexedQuote } from '../src/quotes.ts'

// the live /quotes shape (GIWA Sepolia, 2026-11-28)
const LIVE = [
  { id: '0x0000000000000000000000000000000000000000', symbol: 'ETH', decimals: 18, registered: true, startTickToken0Frame: -196600, revision: '1', updatedAt: 1795385298, ethPerUnitWei: '1000000000000000000' },
  { id: '0x0491d01b7baa35acfd321ba73a2d4c713fae3865', symbol: 'USDC', decimals: 6, registered: true, startTickToken0Frame: -398800, revision: '1', updatedAt: 1795817195, ethPerUnitWei: '601726997751186' },
  { id: '0x27c2c223aa4febd40ccc9c63f7e2ccc3bd92cccc', symbol: 'BALLAST', decimals: 18, registered: true, startTickToken0Frame: -3200, revision: '3', updatedAt: 1795818641, ethPerUnitWei: '4699058485' },
]

test('parseQuoteRow: the live shape; malformed rows are dropped', () => {
  const usdc = parseQuoteRow(LIVE[1])!
  assert.deepEqual(usdc, { address: LIVE[1]!.id, symbol: 'USDC', registered: true, ethPerUnitWei: 601726997751186n })
  assert.equal(parseQuoteRow({ ...LIVE[1], priceKind: 'usd' })!.priceKind, 'usd')
  assert.equal(parseQuoteRow({ ...LIVE[1], ethPerUnitWei: 'abc' })!.ethPerUnitWei, 0n)
  for (const bad of [null, 1, 'x', { id: '0x12', registered: true }, { id: LIVE[1]!.id }, { id: LIVE[1]!.id, registered: 'yes' }])
    assert.equal(parseQuoteRow(bad), null)
})

const ix = (over: Partial<IndexedQuote> = {}): IndexedQuote => ({
  address: '0x0491d01b7baa35acfd321ba73a2d4c713fae3865',
  symbol: 'USDC',
  registered: true,
  ethPerUnitWei: 601726997751186n,
  ...over,
})

test('quoteUsd: ETH-like, fixed, usd peg, indexer, and the refusals', () => {
  const base = { ethUsd: 1660, indexerFresh: true }
  assert.deepEqual(quoteUsd({ ...base, ethLike: true }), { ok: true, usd: 1660, source: 'eth_usd' })
  assert.deepEqual(quoteUsd({ ...base, ethLike: false, fixedUsd: 1, indexerFresh: false }), { ok: true, usd: 1, source: 'fixed_usd' })
  assert.deepEqual(quoteUsd({ ...base, ethLike: false, indexed: ix({ priceKind: 'usd' }), indexerFresh: false }), {
    ok: true,
    usd: 1,
    source: 'usd_peg',
  })
  // the indexer priced USDC at Chainlink's 1661.88: with the same ETH/USD it is a dollar
  const p = quoteUsd({ ...base, ethUsdIndexer: 1661.88321903, ethLike: false, indexed: ix() })
  assert.ok(p.ok && Math.abs(p.usd - 1) < 1e-6, JSON.stringify(p))
  // a tiny price (BALLAST, 4.7e-9 ETH) keeps its precision
  const b = quoteUsd({ ...base, ethLike: false, indexed: ix({ ethPerUnitWei: 4699058485n }) })
  assert.ok(b.ok && Math.abs(b.usd / (4.699058485e-9 * 1660) - 1) < 1e-12)
  const no = (r: ReturnType<typeof quoteUsd>) => (r.ok ? 'ok' : r.reason)
  assert.equal(no(quoteUsd({ ...base, ethLike: false })), 'no_price_source')
  assert.equal(no(quoteUsd({ ...base, ethLike: false, indexed: ix({ ethPerUnitWei: 0n }) })), 'no_price_source')
  assert.equal(no(quoteUsd({ ...base, ethLike: false, indexed: ix({ priceKind: 'none' }) })), 'no_price_source')
  assert.equal(no(quoteUsd({ ...base, ethLike: false, indexed: ix(), indexerFresh: false })), 'stale_price')
})

const fakeFetch = (routes: Record<string, unknown | Error>) =>
  (async (url: string | URL) => {
    const path = new URL(String(url)).pathname
    const v = routes[path]
    if (v instanceof Error) throw v
    if (v === undefined) return new Response('no', { status: 404 })
    return new Response(JSON.stringify(v), { status: 200 })
  }) as typeof fetch

test('indexerQuotes: list and lag; a missing /lag is lag unknown; failures never throw', async () => {
  const ok = await indexerQuotes('https://idx.example', fakeFetch({ '/quotes': LIVE, '/lag': { lagSeconds: 3 } }))()
  assert.ok(ok.ok)
  assert.equal(ok.ok && ok.quotes.length, 3)
  assert.equal(ok.ok && ok.lagS, 3)
  const noLag = await indexerQuotes('https://idx.example', fakeFetch({ '/quotes': LIVE }))()
  assert.equal(noLag.ok && noLag.lagS, null)
  const down = await indexerQuotes('https://idx.example/secret', fakeFetch({ '/quotes': new Error('fetch failed https://idx.example/secret') }))()
  assert.equal(down.ok, false)
  assert.ok(!down.ok && !down.detail.includes('secret'))
  const notList = await indexerQuotes('https://idx.example', fakeFetch({ '/quotes': { error: 1 } }))()
  assert.equal(notList.ok, false)
})
