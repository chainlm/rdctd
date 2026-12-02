// E2: the live stream's event logic, the shared poller and the stream hub (src/api/live.ts).
// Run: pnpm --filter @ballast/indexer test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ACCOUNT_CAP, buildEvent, createHub, decodeCheckpoint, frame, ROW_CAP, startPoller, TOKEN_CAP, type TickRows } from '../src/api/live.ts'

const cp = (t: number, b: number) => `${String(t).padStart(10, '0')}${'91342'.padStart(16, '0')}${String(b).padStart(16, '0')}${'0'.repeat(16)}9${'0'.repeat(16)}`
const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}`
const empty: TickRows = { trades: [], launches: [], claims: [], ann: [] }

test('decodes the block number and timestamp of a Ponder checkpoint', () => {
  assert.deepEqual(decodeCheckpoint(cp(1_764_000_000, 12_345_678)), { t: 1_764_000_000, b: 12_345_678 })
  assert.equal(cp(1, 1).length, 75)
  assert.equal(decodeCheckpoint(''), null)
  assert.equal(decodeCheckpoint('nope'), null)
})

test('an empty block is no event; trades name tokens, traders and fee recipients', () => {
  assert.equal(buildEvent(cp(100, 10), cp(101, 11), empty), null)
  assert.equal(buildEvent(cp(100, 10), cp(101, 11), null), null)
  const T = addr(1).toUpperCase().replace('0X', '0x')
  const ev = buildEvent(cp(100, 10), cp(101, 11), {
    ...empty,
    trades: [
      { token: T, trader: addr(2), fee: addr(3) },
      { token: addr(1), trader: addr(2), fee: null },
    ],
  })!
  assert.deepEqual(ev.tokens, [addr(1)])
  assert.deepEqual(ev.accounts.sort(), [addr(2), addr(3)])
  assert.equal(ev.b, 11)
  assert.equal(ev.t, 101)
  assert.deepEqual([ev.trades, ev.launches, ev.claims, ev.ann, ev.more, ev.reorg], [true, false, false, false, false, false])
})

test('launches, claims and announcements set their flags; junk addresses are ignored', () => {
  const ev = buildEvent(cp(100, 10), cp(102, 12), {
    trades: [],
    launches: [{ token: addr(5), creator: addr(6) }],
    claims: [{ recipient: addr(7), token: addr(5) }],
    ann: [{ token: addr(8) }, { token: 'not-an-address' }],
  })!
  assert.deepEqual(ev.tokens.sort(), [addr(5), addr(8)])
  assert.deepEqual(ev.accounts.sort(), [addr(6), addr(7)])
  assert.deepEqual([ev.trades, ev.launches, ev.claims, ev.ann], [false, true, true, true])
})

test('lists over their caps are cut and flagged `more`', () => {
  const many = Array.from({ length: TOKEN_CAP + 5 }, (_, i) => ({ token: addr(1000 + i), trader: addr(1), fee: null }))
  const ev = buildEvent(cp(100, 10), cp(101, 11), { ...empty, trades: many })!
  assert.equal(ev.tokens.length, TOKEN_CAP)
  assert.equal(ev.more, true)
  const traders = Array.from({ length: ACCOUNT_CAP + 1 }, (_, i) => ({ token: addr(1), trader: addr(5000 + i), fee: null }))
  assert.equal(buildEvent(cp(100, 10), cp(101, 11), { ...empty, trades: traders })!.more, true)
  const cut = Array.from({ length: ROW_CAP + 1 }, () => ({ token: addr(1), trader: addr(2), fee: null }))
  assert.equal(buildEvent(cp(100, 10), cp(101, 11), { ...empty, trades: cut })!.more, true)
})

test('a checkpoint that goes back is a reorg', () => {
  const ev = buildEvent(cp(105, 15), cp(103, 13), null)!
  assert.equal(ev.reorg, true)
  assert.equal(ev.more, true)
  assert.equal(ev.b, 13)
})

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

test('one database query per tick, whatever the number of clients; each client gets every event', async () => {
  let queries = 0
  let block = 10
  const prevSeen: number[] = []
  const hub = createHub({ maxClients: 100, maxPerIp: 100, heartbeatMs: 60_000 })
  const poller = startPoller({
    intervalMs: 20,
    tick: async (_prev, prevTs) => {
      queries++
      prevSeen.push(prevTs)
      // a new block with one trade every other tick
      if (queries % 2 === 0) block++
      return { cp: cp(1000 + block, block), rows: { ...empty, trades: [{ token: addr(block), trader: addr(2), fee: null }] } }
    },
    onEvent: (ev) => hub.broadcast(frame('change', ev)),
  })
  const readers = Array.from({ length: 50 }, (_, i) => {
    const s = hub.open(`10.0.0.${i}`, frame('hello', { b: 0 }))
    assert.ok(typeof s !== 'string')
    return { reader: s.getReader(), got: [] as string[] }
  })
  assert.equal(hub.size(), 50)
  const dec = new TextDecoder()
  const pump = readers.map(async (r) => {
    for (;;) {
      const { value, done } = await r.reader.read()
      if (done) return
      r.got.push(dec.decode(value))
    }
  })
  await sleep(230)
  poller.stop()
  const ticks = poller.ticks()
  hub.stop()
  await Promise.all(pump)
  // the poller ran on its own clock: about 230 / 20 ticks, never one per client
  assert.equal(queries, ticks)
  assert.ok(ticks >= 5 && ticks <= 14, `ticks ${ticks}`)
  const events = readers[0]!.got.filter((x) => x.startsWith('event: change')).length
  assert.ok(events >= 2, `events ${events}`)
  for (const r of readers) assert.equal(r.got.filter((x) => x.startsWith('event: change')).length, events)
  assert.ok(readers.every((r) => r.got.some((x) => x.startsWith('event: hello'))))
  // the watermark is the previous block's timestamp
  assert.ok(prevSeen.slice(2).every((t) => t >= 1010))
  assert.equal(hub.size(), 0)
})

test('streams are capped in all and per address; a closed stream frees its slot', async () => {
  const hub = createHub({ maxClients: 3, maxPerIp: 2, heartbeatMs: 60_000 })
  const hello = frame('hello', {})
  const a = hub.open('1.1.1.1', hello)
  const b = hub.open('1.1.1.1', hello)
  assert.equal(hub.open('1.1.1.1', hello), 'ip')
  const c = hub.open('2.2.2.2', hello)
  assert.equal(hub.open('3.3.3.3', hello), 'full')
  assert.ok(typeof a !== 'string' && typeof b !== 'string' && typeof c !== 'string')
  await a.cancel()
  assert.equal(hub.size(), 2)
  assert.ok(typeof hub.open('1.1.1.1', hello) !== 'string')
  // an aborted request (client gone) is dropped too
  const ac = new AbortController()
  hub.stop()
  const hub2 = createHub({ maxClients: 3, maxPerIp: 3, heartbeatMs: 60_000 })
  hub2.open('4.4.4.4', hello, ac.signal)
  assert.equal(hub2.size(), 1)
  ac.abort()
  assert.equal(hub2.size(), 0)
  hub2.stop()
})

test('a client that stops reading is dropped instead of queueing without bound', () => {
  const hub = createHub({ maxClients: 10, maxPerIp: 10, heartbeatMs: 60_000, maxQueued: 8 })
  const s = hub.open('5.5.5.5', frame('hello', {}))
  assert.ok(typeof s !== 'string')
  for (let i = 0; i < 20; i++) hub.broadcast(frame('change', { i }))
  assert.equal(hub.size(), 0)
  hub.stop()
})

test('the first reading is a baseline, not an event', async () => {
  let events = 0
  const p = startPoller({
    intervalMs: 10,
    tick: async () => ({ cp: cp(500, 50), rows: { ...empty, trades: [{ token: addr(1), trader: addr(2), fee: null }] } }),
    onEvent: () => events++,
  })
  await sleep(60)
  p.stop()
  assert.equal(events, 0)
  assert.deepEqual(p.head(), { b: 50, t: 500, c: 50 })
})
