// The container entry's network guard (scripts/indexer-entry.mjs): which chain a container is set to, and the claim
// that keeps one database to one chain. The SQL itself is exercised against Postgres in the deploy check
// (deploy/coolify/README.md); here a recording client stands in for it.
// Run: pnpm --filter @rdctd/indexer test
import { test } from 'node:test'
import assert from 'node:assert/strict'
// @ts-expect-error: a plain .mjs script without types
import { chainIdOf, claimNetwork } from '../../../scripts/indexer-entry.mjs'

test('testnet is the default chain; mainnet is named', () => {
  assert.equal(chainIdOf({}), 84532)
  assert.equal(chainIdOf({ PONDER_CHAIN: '' }), 84532)
  assert.equal(chainIdOf({ PONDER_CHAIN: 'base-sepolia' }), 84532)
  assert.equal(chainIdOf({ PONDER_CHAIN: 'base' }), 8453)
  assert.throws(() => chainIdOf({ PONDER_CHAIN: 'giwa' }), /PONDER_CHAIN/)
  assert.throws(() => chainIdOf({ PONDER_CHAIN: 'mainnet' }), /PONDER_CHAIN/)
})

/** A client whose rdctd_meta.network row holds `held` once something was inserted (or from the start). */
function fakeClient(held: number | null) {
  const sql: string[] = []
  let row = held
  return {
    sql,
    async query(text: string, params?: unknown[]) {
      sql.push(text.trim().split(/\s+/).slice(0, 3).join(' '))
      if (text.startsWith('insert into rdctd_meta.network') && row === null) row = Number(params![0])
      if (text.startsWith('select chain_id')) return { rows: row === null ? [] : [{ chain_id: String(row) }] }
      return { rows: [] }
    },
  }
}

test('an empty database is claimed for the chain that starts first', async () => {
  const c = fakeClient(null)
  await claimNetwork(c, 91341)
  assert.ok(c.sql.includes('commit'))
  assert.ok(c.sql.some((s) => s.startsWith('select pg_advisory_xact_lock')))
})

test('the same chain starts again', async () => {
  const c = fakeClient(84532)
  await claimNetwork(c, 84532)
  assert.ok(!c.sql.includes('rollback'))
})

test('a database that holds another chain stops the container', async () => {
  const c = fakeClient(84532)
  await assert.rejects(claimNetwork(c, 91341), /holds chain 84532's data.*set to chain 91341.*Use an empty database/)
})

test('indexingId: a given id wins, then the image\'s own, then the source and build ids', async () => {
  const { indexingId } = await import('../../../scripts/indexer-entry.mjs')
  assert.equal(indexingId({ INDEXING_ID: 'ABCDEF012345' }, 'ffff'), 'abcdef012345')
  // a server that builds from the repository gives none: the image's hash of the indexing sources names the schema
  assert.equal(indexingId({ INDEXING_ID: 'local', SOURCE_ID: 'c0ffee' }, 'ffff'), 'ffff')
  assert.equal(indexingId({ SOURCE_ID: 'c0ffee' }, 'ffff'), 'ffff')
  assert.equal(indexingId({ SOURCE_ID: 'c0ffee', BUILD_ID: 'b1' }, null), 'c0ffee')
  assert.equal(indexingId({}, null), 'local')
})
