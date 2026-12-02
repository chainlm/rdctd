// D-H2: on-chain strings with a NUL byte (or other bytes Postgres rejects) must never reach a text column raw.
// Run: pnpm --filter @ballast/indexer test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { clean, cleanText, META_KEYS, METADATA_JSON_CAPS, TEXT_CAPS, tokenMetadataJson } from '../src/text.ts'

const bytes = (s: string) => new TextEncoder().encode(s).length

// PGlite ships with ponder (it is the dev database); load the copy pnpm installed next to it.
async function pglite() {
  const here = dirname(fileURLToPath(import.meta.url))
  const ponderDir = realpathSync(join(here, '..', 'node_modules', 'ponder'))
  const entry = join(dirname(ponderDir), '@electric-sql', 'pglite', 'dist', 'index.js')
  const { PGlite } = (await import(pathToFileURL(entry).href)) as { PGlite: new () => PgLite }
  const db = new PGlite()
  // the text columns the handlers write, shaped as in ponder.schema.ts
  await db.exec(`
    create table token (id text primary key, name text not null, symbol text not null, contract_uri text not null,
      metadata text not null, quote_symbol text not null);
    create table token_metadata (token text not null, key text not null, value text not null, primary key (token, key));
    create table announcement (id text not null, token text not null, description text not null, uri text not null,
      primary key (token, id));
    create table quote_asset (id text primary key, symbol text not null);
  `)
  return db
}
type PgLite = { exec(sql: string): Promise<unknown>; query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> }

// --- cleanText -------------------------------------------------------------------------------------------------

test('cleanText removes NUL bytes', () => {
  assert.equal(cleanText('Pe\u0000pe', 64), 'Pepe')
  assert.equal(cleanText('\u0000\u0000', 64), '')
  assert.equal(cleanText('a\u0000b\u0000c', 64), 'abc')
})

test('cleanText replaces lone surrogates with U+FFFD and keeps valid pairs', () => {
  assert.equal(cleanText('a\uD800b', 64), 'a�b') // lone high
  assert.equal(cleanText('a\uDC00b', 64), 'a�b') // lone low
  assert.equal(cleanText('x\uD83D', 64), 'x�') // high at the end
  assert.equal(cleanText('🐸', 64), '🐸') // a valid pair stays
})

test('cleanText caps at the UTF-8 byte limit without splitting a character', () => {
  assert.equal(cleanText('abcdef', 4), 'abcd')
  // 'é' is 2 bytes, '한' 3 bytes, '🐸' 4 bytes: a cap inside a character drops the whole character
  assert.equal(cleanText('aé', 2), 'a')
  assert.equal(cleanText('a한', 3), 'a')
  assert.equal(cleanText('a한', 4), 'a한')
  assert.equal(cleanText('a🐸', 4), 'a')
  assert.equal(cleanText('a🐸', 5), 'a🐸')
  const long = '한'.repeat(1000)
  const out = cleanText(long, TEXT_CAPS.name)
  assert.ok(bytes(out) <= TEXT_CAPS.name)
  assert.equal(out, '한'.repeat(Math.floor(TEXT_CAPS.name / 3)))
})

test('cleanText: empty and non-string input', () => {
  assert.equal(cleanText('', 64), '')
  assert.equal(cleanText(undefined, 64), '')
  assert.equal(cleanText(null, 64), '')
  assert.equal(cleanText(42, 64), '')
})

test('cleanText leaves ordinary text alone (newlines, BOM, other controls)', () => {
  assert.equal(cleanText('line 1\nline 2\ttab', 8192), 'line 1\nline 2\ttab')
  assert.equal(cleanText('﻿bom', 64), '﻿bom')
  assert.equal(cleanText('ipfs://bafy/x?y=1#z', 2048), 'ipfs://bafy/x?y=1#z')
})

test('field caps', () => {
  assert.deepEqual(TEXT_CAPS, { name: 256, symbol: 64, uri: 2048, metadataKey: 128, metadataValue: 8192, description: 8192 })
  assert.equal(bytes(clean.symbol('S'.repeat(500))), 64)
  assert.equal(bytes(clean.uri('u'.repeat(5000))), 2048)
  assert.equal(bytes(clean.metadataKey('k'.repeat(500))), 128)
  assert.equal(bytes(clean.metadataValue('v'.repeat(20000))), 8192)
  assert.equal(bytes(clean.description('d'.repeat(20000))), 8192)
})

// --- Postgres (PGlite) ---------------------------------------------------------------------------------------

const NUL = 'Pe\u0000pe'

test('postgres rejects a raw NUL string in a text column (the D-H2 failure)', async () => {
  const db = await pglite()
  await assert.rejects(
    db.query('insert into token values ($1, $2, $3, $4, $5, $6)', ['0x01', NUL, 'P', '', '{}', 'ETH']),
    /invalid byte sequence for encoding "UTF8": 0x00/,
  )
})

test('every cleaned on-chain string inserts and updates into its text column', async () => {
  const db = await pglite()
  const evil = `${NUL}\uD800${'x'.repeat(10_000)}`
  // LaunchTaxConfigured: name/symbol/contractURI read from the token, metadata JSON built from cleaned rows
  const key = clean.metadataKey(`web\u0000site${evil}`)
  const value = clean.metadataValue(`https://e.x/\u0000${evil}`)
  await db.query('insert into token_metadata values ($1, $2, $3)', ['0x01', key, value])
  const rows = (await db.query('select key, value from token_metadata where token = $1', ['0x01'])).rows
  const metadata = JSON.stringify(Object.fromEntries(rows.map((r) => [r.key, r.value])))
  await db.query('insert into token values ($1, $2, $3, $4, $5, $6)', [
    '0x01', clean.name(evil), clean.symbol(evil), clean.uri(evil), metadata, clean.symbol(`W\u0000ETH`),
  ])
  // NameUpdated / SymbolUpdated / ContractURIUpdated
  await db.query('update token set name = $1, symbol = $2, contract_uri = $3 where id = $4', [
    clean.name(NUL), clean.symbol(NUL), clean.uri(NUL), '0x01',
  ])
  // QuoteRegistered: the quote asset's own symbol()
  await db.query('insert into quote_asset values ($1, $2)', ['0x02', clean.symbol(`U\u0000SDC`)])
  // AnnouncementPosted
  await db.query('insert into announcement values ($1, $2, $3, $4)', ['0xaa', '0x01', clean.description(evil), clean.uri(evil)])

  const [t] = (await db.query('select * from token')).rows
  assert.equal(t.name, 'Pepe')
  assert.equal(t.symbol, 'Pepe')
  assert.equal(t.contract_uri, 'Pepe')
  assert.equal(t.quote_symbol, 'WETH')
  assert.deepEqual(Object.keys(JSON.parse(t.metadata as string)), [key])
  assert.ok(bytes(key) <= TEXT_CAPS.metadataKey && !key.includes('\u0000'))
  const [a] = (await db.query('select * from announcement')).rows
  assert.ok(bytes(a.description as string) <= TEXT_CAPS.description)
  assert.ok((a.description as string).startsWith('Pepe�xxx'))
  assert.equal((await db.query('select symbol from quote_asset')).rows[0].symbol, 'USDC')
})

test('announcements are keyed by (token, id): another token cannot pre-empt an id', async () => {
  const db = await pglite()
  const ins = 'insert into announcement values ($1, $2, $3, $4) on conflict do nothing'
  await db.query(ins, ['0xaa', '0xattacker', 'squat', ''])
  await db.query(ins, ['0xaa', '0xvictim', 'real', ''])
  await db.query(ins, ['0xaa', '0xvictim', 'replay', '']) // same (token, id) twice: first one wins
  const rows = (await db.query("select description from announcement where token = '0xvictim'")).rows
  assert.deepEqual(rows, [{ description: 'real' }])
})

// --- token.metadata (served in every list row) ----------------------------------------------------------------

const C = METADATA_JSON_CAPS
const normal = {
  image: 'ipfs://bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy',
  description: 'd'.repeat(1000),
  website: 'https://example.org/'.padEnd(C.link, 'w'),
  x: 'https://x.com/'.padEnd(C.link, 'x'),
  telegram: 'https://t.me/'.padEnd(C.link, 't'),
}
const entries = (o: Record<string, string>) => Object.entries(o).map(([key, value]) => ({ key, value }))
const flood = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ key: `k${String(i).padStart(5, '0')}`, value: 'v'.repeat(TEXT_CAPS.metadataValue) }))

test('token.metadata with 5,000 extra keys stays under the cap and keeps the known keys', () => {
  const json = tokenMetadataJson([...flood(5000), ...entries(normal)])
  assert.ok(bytes(json) <= C.total, `${bytes(json)} bytes`)
  const m = JSON.parse(json) as Record<string, string>
  for (const k of META_KEYS) assert.equal(m[k], normal[k], k)
  const extras = Object.keys(m).filter((k) => !(META_KEYS as readonly string[]).includes(k))
  assert.ok(extras.length <= C.extraKeys)
  assert.deepEqual(extras, extras.slice().sort())
  assert.ok(extras.every((k) => bytes(m[k]) <= C.extraValue))
})

test('token.metadata: a normal description and four links fit whole; the cap holds in the worst case', () => {
  assert.deepEqual(JSON.parse(tokenMetadataJson(entries(normal))), normal)
  // image and links at their caps, then a description at its cap made of a character JSON escapes 6x (\u0001)
  const worst = { ...normal, image: 'i'.repeat(C.image), description: '\u0001'.repeat(C.description) }
  const json = tokenMetadataJson(entries(worst))
  assert.ok(bytes(json) <= C.total, `${bytes(json)} bytes`)
  const m = JSON.parse(json) as Record<string, string>
  assert.equal(m.image, worst.image)
  assert.equal(m.telegram, normal.telegram)
  assert.ok(m.description.length > 0 && worst.description.startsWith(m.description))
})

test('token.metadata: over-long links are left out, not cut; description is cut; odd keys', () => {
  const m = JSON.parse(
    tokenMetadataJson([
      { key: 'image', value: `data:image/png;base64,${'A'.repeat(C.image)}` },
      { key: 'website', value: `https://e.x/${'a'.repeat(C.link)}` },
      { key: 'x', value: 'https://x.com/ok' },
      { key: 'description', value: 'd'.repeat(C.description + 100) },
      { key: 'k'.repeat(C.extraKey + 1), value: 'long key' },
      { key: '__proto__', value: 'plain key' },
      { key: 'p\u0000x', value: 'v\u0000' },
    ]),
  ) as Record<string, string>
  assert.equal(m.image, undefined)
  assert.equal(m.website, undefined)
  assert.equal(m.x, 'https://x.com/ok')
  assert.equal(bytes(m.description), C.description)
  assert.equal(m['k'.repeat(C.extraKey + 1)], undefined)
  assert.ok(Object.prototype.hasOwnProperty.call(m, '__proto__'))
  assert.equal(m.px, 'v')
  assert.equal(tokenMetadataJson([]), '{}')
})

test('5,000 metadata rows in postgres: the bounded read of metadataJson builds a JSON under the cap', async () => {
  const db = await pglite()
  const rows = [...flood(5000), ...entries(normal)]
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500)
    await db.query(
      `insert into token_metadata values ${chunk.map((_, j) => `('0x01', $${2 * j + 1}, $${2 * j + 2})`).join(',')}`,
      chunk.flatMap((r) => [r.key, r.value]),
    )
  }
  // the two reads metadataJson does in src/index.ts: the known keys, then the first others by key
  const keys = [...META_KEYS]
  const known = (await db.query('select key, value from token_metadata where token = $1 and key = any($2)', ['0x01', keys])).rows
  const others = (
    await db.query('select key, value from token_metadata where token = $1 and key <> all($2) order by key limit $3', [
      '0x01', keys, C.extraKeys * 4,
    ])
  ).rows
  assert.equal(known.length, 5)
  assert.equal(others.length, C.extraKeys * 4)
  const json = tokenMetadataJson([...known, ...others] as { key: string; value: string }[])
  assert.ok(bytes(json) <= C.total, `${bytes(json)} bytes`)
  await db.query("insert into token values ('0x01', 'n', 's', '', $1, 'ETH')", [json])
  const stored = JSON.parse((await db.query('select metadata from token')).rows[0].metadata as string)
  for (const k of META_KEYS) assert.equal(stored[k], normal[k], k)
})
