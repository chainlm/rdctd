import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  coinbaseSpot,
  MAX_ROUND_AGE_S,
  readEthUsd,
  type ChainlinkReader,
  type PriceDeps,
  type Round,
} from '../src/prices.ts'

const NOW = 1_800_000_000
const usd8 = (v: number) => BigInt(Math.round(v * 1e8))

const reader = (host: string, r: Round | Error): ChainlinkReader & { calls: number } => {
  const x = {
    host,
    calls: 0,
    async latest() {
      x.calls++
      if (r instanceof Error) throw r
      return r
    },
  }
  return x
}

const fresh = (usd: number, ageS = 60): Round => ({ answer: usd8(usd), updatedAt: BigInt(NOW - ageS) })

const deps = (over: Partial<PriceDeps> = {}): PriceDeps => ({
  chainlink: [reader('a.example', fresh(3000)), reader('b.example', fresh(3000))],
  spot: async () => 3010,
  nowS: () => NOW,
  ...over,
})

const fetchJson =
  (body: unknown, status = 200): typeof fetch =>
  async () =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })

test('both sources agree: the mean, from the first RPC', async () => {
  const b = reader('b.example', fresh(3000))
  const r = await readEthUsd(deps({ chainlink: [reader('a.example', fresh(3000)), b] }))
  assert.equal(r.ok, true)
  assert.ok(r.ok)
  assert.equal(r.ethUsd, 3005)
  assert.equal(r.chainlink, 3000)
  assert.equal(r.spot, 3010)
  assert.equal(r.rpcHost, 'a.example')
  assert.equal(b.calls, 0, 'the second RPC is not asked when the first answers')
})

test('stale round: refused past 2 h, accepted at exactly 2 h', async () => {
  const at = (age: number) =>
    readEthUsd(deps({ chainlink: [reader('a', fresh(3000, age)), reader('b', fresh(3000, age))] }))
  assert.equal((await at(MAX_ROUND_AGE_S)).ok, true)
  const stale = await at(MAX_ROUND_AGE_S + 1)
  assert.equal(stale.ok, false)
  assert.equal(!stale.ok && stale.reason, 'chainlink_stale')
  const future = await at(-3600)
  assert.equal(!future.ok && future.reason, 'chainlink_stale')
})

test('non-positive answers are refused', async () => {
  for (const answer of [0n, -1n, -300_000_000_000n]) {
    const round = { answer, updatedAt: BigInt(NOW - 10) }
    const r = await readEthUsd(deps({ chainlink: [reader('a', round), reader('b', round)] }))
    assert.equal(!r.ok && r.reason, 'chainlink_nonpositive')
  }
})

test('one RPC down: the next one answers; all down: skipped', async () => {
  const r = await readEthUsd(
    deps({ chainlink: [reader('a', new Error('ECONNREFUSED')), reader('b', fresh(3000))] }),
  )
  assert.ok(r.ok)
  assert.equal(r.rpcHost, 'b')
  const lagging = await readEthUsd(
    deps({ chainlink: [reader('a', fresh(2000, 99_999)), reader('b', fresh(3000))] }),
  )
  assert.ok(lagging.ok, 'a stale RPC falls through to a fresh one')
  const down = await readEthUsd(
    deps({
      chainlink: [reader('a', new Error('timeout')), reader('b', new Error('502 https://key.example/abc'))],
    }),
  )
  assert.equal(down.ok, false)
  assert.equal(!down.ok && down.reason, 'chainlink_unavailable')
  assert.ok(!down.ok && !down.detail.includes('/abc'), 'URLs in errors are cut to their host')
})

test('disagreement beyond 2% is refused, within 2% is averaged', async () => {
  // 60 / 3030 = 1.98%: accepted; 61 / 3030.5 = 2.01%: refused
  assert.equal((await readEthUsd(deps({ spot: async () => 3060 }))).ok, true)
  const r = await readEthUsd(deps({ spot: async () => 3061 }))
  assert.equal(!r.ok && r.reason, 'disagree')
  assert.equal((await readEthUsd(deps({ spot: async () => 2941 }))).ok, true)
  assert.equal((await readEthUsd(deps({ spot: async () => 2939 }))).ok, false)
})

test('second source down or malformed: skipped', async () => {
  const down = await readEthUsd(deps({ spot: async () => Promise.reject(new Error('fetch failed')) }))
  assert.equal(!down.ok && down.reason, 'spot_unavailable')
  const nan = await readEthUsd(deps({ spot: async () => Number.NaN }))
  assert.equal(!nan.ok && nan.reason, 'spot_unavailable')
  const bodies: [unknown, number?][] = [
    [{ data: { amount: 'abc', base: 'ETH', currency: 'USD' } }],
    [{ data: { amount: '-5', base: 'ETH', currency: 'USD' } }],
    [{ data: { amount: 3000, base: 'ETH', currency: 'USD' } }],
    [{ data: { amount: '3000', base: 'BTC', currency: 'USD' } }],
    [{ data: { amount: '3000', base: 'ETH', currency: 'KRW' } }],
    [{ error: 'nope' }],
    ['<html>not json</html>'],
    [{ data: { amount: '3000', base: 'ETH', currency: 'USD' } }, 500],
  ]
  for (const [body, status] of bodies) {
    const r = await readEthUsd(deps({ spot: coinbaseSpot(fetchJson(body, status)) }))
    assert.equal(!r.ok && r.reason, 'spot_unavailable', JSON.stringify(body))
  }
})

test('coinbaseSpot parses the live answer shape', async () => {
  const spot = coinbaseSpot(fetchJson({ data: { amount: '1685.395', base: 'ETH', currency: 'USD' } }))
  assert.equal(await spot(), 1685.395)
  const r = await readEthUsd(deps({ chainlink: [reader('a', fresh(1690))], spot }))
  assert.ok(r.ok)
  assert.equal(r.ethUsd, (1690 + 1685.395) / 2)
})
