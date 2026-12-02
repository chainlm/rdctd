// The container entry's network guard (scripts/indexer-entry.mjs): which chain a container is set to, and the claim
// that keeps one database to one chain. The SQL itself is exercised against Postgres in the deploy check
// (deploy/coolify/README.md, "Ağ koruması"); here a recording client stands in for it.
// Run: pnpm --filter @ballast/indexer test
import { test } from 'node:test'
import assert from 'node:assert/strict'
// @ts-expect-error: a plain .mjs script without types
import { chainIdOf, claimNetwork } from '../../../scripts/indexer-entry.mjs'

test('testnet is the default chain; mainnet needs its own chain id', () => {
  assert.equal(chainIdOf({}), 91342)
  assert.equal(chainIdOf({ PONDER_CHAIN: 'giwa-sepolia', GIWA_CHAIN_ID: '1' }), 91342)
  assert.equal(chainIdOf({ PONDER_CHAIN: 'giwa', GIWA_CHAIN_ID: '91341' }), 91341)
  assert.throws(() => chainIdOf({ PONDER_CHAIN: 'giwa' }), /GIWA_CHAIN_ID/)
  assert.throws(() => chainIdOf({ PONDER_CHAIN: 'giwa', GIWA_CHAIN_ID: '91342' }), /GIWA_CHAIN_ID/)
  assert.throws(() => chainIdOf({ PONDER_CHAIN: 'giwa', GIWA_CHAIN_ID: '31337' }), /GIWA_CHAIN_ID/)
  assert.throws(() => chainIdOf({ PONDER_CHAIN: 'giwa', GIWA_CHAIN_ID: 'x' }), /GIWA_CHAIN_ID/)
  assert.throws(() => chainIdOf({ PONDER_CHAIN: 'base' }), /PONDER_CHAIN/)
})

/** A client whose ballast_meta.network row holds `held` once something was inserted (or from the start). */
function fakeClient(held: number | null) {
  const sql: string[] = []
  let row = held
  return {
    sql,
    async query(text: string, params?: unknown[]) {
      sql.push(text.trim().split(/\s+/).slice(0, 3).join(' '))
      if (text.startsWith('insert into ballast_meta.network') && row === null) row = Number(params![0])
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
  const c = fakeClient(91342)
  await claimNetwork(c, 91342)
  assert.ok(!c.sql.includes('rollback'))
})

test('a database that holds another chain stops the container', async () => {
  const c = fakeClient(91342)
  await assert.rejects(claimNetwork(c, 91341), /holds chain 91342's data.*set to chain 91341.*Wipe the database first/)
})
