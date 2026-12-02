// Container entry of the indexer image (apps/indexer/Dockerfile copies it to /app/apps/indexer/entry.mjs). It gets the
// database ready for the process the container runs, then prints that process's ponder arguments on stdout (one line)
// for the shell to exec, so ponder itself receives the container's signals. Everything else goes to stderr.
//
// ROLE=indexer (default): one indexer slot, SLOT=blue|green (deploy/docker-compose.yml). Its schema is
//   rdctd_<slot>_<indexing id> (INDEXING_ID, the hash of everything that shapes the index: .github/workflows/
//   the image build). The same slot with the same indexing id resumes its own schema after a restart (Ponder's crash
//   recovery); a new indexing id indexes from the start block into a new schema while the live one keeps serving.
//   It runs `ponder start --views-schema rdctd_live`: once caught up, Ponder points the views of rdctd_live at this
//   schema in one transaction, and the public API follows. INDEXER_ON=0 idles the slot (prints "idle"): a stopped slot
//   that a full restart of the service would otherwise start again.
//   Before starting it prunes old index schemas: kept are its own, the one rdctd_live points at, any with a live
//   heartbeat and the newest other finished one (the rollback target); dropped are the other rdctd_<slot>_<id> and
//   rdctd_<id> (pre-slot) schemas. Nothing else is touched (rdctd_app, rdctd_live, ponder_sync, ...).
// ROLE=api: the public API, `ponder serve` on rdctd_live. If rdctd_live does not exist yet (the first start after
//   the move to slots, or after it was dropped by hand), it is created from the newest finished index schema, so the
//   API serves that index until a slot takes over; with none at all it waits.
//
// Both roles first claim the database for their chain (rdctd_meta.network, one row): a database holds one chain's
// data only. The first process to start writes its chain id; a process set to another chain stops before touching
// anything (exit 1, the reason in its log). Moving a database to another chain (testnet → mainnet) means wiping it
// first.
//
// PONDER_SCHEMA overrides the indexer's schema (local runs). VIEWS_SCHEMA overrides rdctd_live.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROLE = process.env.ROLE || 'indexer'
const VIEWS = process.env.VIEWS_SCHEMA || 'rdctd_live'
const PORT = process.env.PORT || '42069'
// index schemas this script may drop or read from: rdctd_<slot>_<id> and the older rdctd_<id>
const INDEX_SCHEMA = /^rdctd_(?:(?:blue|green)_)?[0-9a-f]{12}$/
// longer than Ponder's own 25 s heartbeat timeout: a schema whose process wrote within this window is in use
const FRESH_MS = 60_000

// the same names ponder.config.ts takes
const CHAIN_IDS = { 'base-sepolia': 84532, base: 8453 }

/** The id the image worked out for itself at build time (apps/indexer/Dockerfile writes .indexing-id next to this
 *  file: a hash of the sources that shape the index), or null outside an image. */
function imageIndexingId() {
  try {
    return readFileSync(fileURLToPath(new URL('./.indexing-id', import.meta.url)), 'utf8').trim() || null
  } catch {
    return null
  }
}

/** Which indexing id names the schema: the one the build was given (INDEXING_ID, from scripts/indexing-id.sh), else
 *  the image's own, else the source or build id. A build that was given none (INDEXING_ID unset or "local", as when
 *  the server builds the image itself) still re-indexes only when the indexing sources change. */
export function indexingId(env, fromImage) {
  const given = env.INDEXING_ID && env.INDEXING_ID !== 'local' ? env.INDEXING_ID : null
  return (given || fromImage || env.SOURCE_ID || env.BUILD_ID || 'local').toLowerCase()
}

const log = (msg) => process.stderr.write(`[entry] ${msg}\n`)
const out = (line) => process.stdout.write(`${line}\n`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ident = (s) => `"${s.replace(/"/g, '""')}"`

async function connect() {
  // loaded here, not at the top: the tests import the helpers below from scripts/, where pg is not installed
  const { default: pg } = await import('pg')
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL, application_name: `rdctd_entry_${ROLE}` })
  // the database may still be starting with the stack
  for (let i = 1; ; i++) {
    try {
      await client.connect()
      return client
    } catch (e) {
      if (i >= 30) throw e
      log(`database not reachable yet (${e.message}); retrying`)
      await sleep(2_000)
    }
  }
}

/** The schema the views of `views` point at (a view's rewrite rule depends on the table it reads), or null. */
async function liveTarget(client, views) {
  const { rows } = await client.query(
    `select tn.nspname as schema from pg_class v
       join pg_namespace vn on vn.oid = v.relnamespace
       join pg_rewrite r on r.ev_class = v.oid
       join pg_depend d on d.objid = r.oid and d.classid = 'pg_rewrite'::regclass and d.refclassid = 'pg_class'::regclass
       join pg_class t on t.oid = d.refobjid and t.oid <> v.oid
       join pg_namespace tn on tn.oid = t.relnamespace
      where vn.nspname = $1 and v.relname = '_ponder_meta' and v.relkind = 'v'
      limit 1`,
    [views],
  )
  return rows[0]?.schema ?? null
}

/** Every index schema with its Ponder app metadata (null when it has no readable _ponder_meta table). */
async function indexSchemas(client) {
  const { rows } = await client.query(`select nspname from pg_namespace where nspname like 'rdctd\\_%'`)
  const list = []
  for (const { nspname } of rows) {
    if (!INDEX_SCHEMA.test(nspname)) continue
    let app = null
    try {
      const r = await client.query(`select value from ${ident(nspname)}."_ponder_meta" where key = 'app'`)
      app = r.rows[0]?.value ?? null
    } catch {
      // no meta table: a schema still being created, or not Ponder's; left alone
    }
    list.push({ schema: nspname, app })
  }
  return list
}

/** The chain this container indexes or serves, from the same variables ponder.config.ts reads. */
export function chainIdOf(env) {
  const network = env.PONDER_CHAIN || 'base-sepolia'
  const id = CHAIN_IDS[network]
  if (!id) throw new Error(`PONDER_CHAIN must be base-sepolia or base (got ${network})`)
  return id
}

/** Claims the database for chainId, or throws when it already holds another chain's data. */
export async function claimNetwork(client, chainId) {
  await client.query('begin')
  try {
    // two containers starting together (api and a slot, the bot) create the table once
    await client.query(`select pg_advisory_xact_lock(hashtext('rdctd_meta.network'))`)
    await client.query('create schema if not exists rdctd_meta')
    await client.query(
      `create table if not exists rdctd_meta.network (
         one boolean primary key default true check (one),
         chain_id bigint not null,
         claimed_at timestamptz not null default now())`,
    )
    await client.query('insert into rdctd_meta.network (chain_id) values ($1) on conflict (one) do nothing', [chainId])
    const { rows } = await client.query('select chain_id from rdctd_meta.network')
    await client.query('commit')
    const held = Number(rows[0].chain_id)
    if (held !== chainId)
      throw new Error(
        `this database holds chain ${held}'s data and this container is set to chain ${chainId}: nothing was started. ` +
          'Use an empty database or fix PONDER_CHAIN.',
      )
    log(`database claimed for chain ${chainId}`)
  } catch (e) {
    await client.query('rollback').catch(() => {})
    throw e
  }
}

const fresh = (app) => app?.is_locked === 1 && Number(app.heartbeat_at) + FRESH_MS > Date.now()
const ready = (app) => app?.is_ready === 1

async function prune(client, self) {
  const live = await liveTarget(client, VIEWS)
  const all = await indexSchemas(client)
  const keep = new Set([self, live].filter(Boolean))
  for (const s of all) if (fresh(s.app)) keep.add(s.schema)
  const rest = all.filter((s) => !keep.has(s.schema) && s.app)
  // the newest finished other index stays as the rollback target
  const previous = rest.filter((s) => ready(s.app)).sort((a, b) => Number(b.app.heartbeat_at) - Number(a.app.heartbeat_at))[0]
  if (previous) keep.add(previous.schema)
  const drop = rest.filter((s) => !keep.has(s.schema)).map((s) => s.schema)
  log(`schemas: live=${live ?? 'none'} self=${self} kept=[${[...keep].join(', ')}] dropping=[${drop.join(', ')}]`)
  for (const s of drop) {
    // CASCADE takes the schema's tables, triggers and functions; the views of rdctd_live never point here (kept)
    await client.query(`drop schema if exists ${ident(s)} cascade`)
    log(`dropped ${s}`)
  }
}

async function indexer() {
  if (process.env.INDEXER_ON === '0') {
    log('INDEXER_ON=0: this slot idles')
    return 'idle'
  }
  let schema = process.env.PONDER_SCHEMA
  if (!schema) {
    // no SLOT: an older compose file that still runs one `indexer` service; it becomes the blue slot, and the
    // indexer-blue container of the current compose file later resumes the same schema
    const slot = process.env.SLOT || 'blue'
    if (!process.env.SLOT) log('SLOT is not set: running as the blue slot (deploy/docker-compose.yml sets it)')
    if (slot !== 'blue' && slot !== 'green') throw new Error(`SLOT must be blue or green (got ${slot})`)
    const id = indexingId(process.env, imageIndexingId()).slice(0, 12)
    if (!/^[0-9a-z]+$/.test(id)) throw new Error(`not an indexing id: ${id}`)
    schema = `rdctd_${slot}_${id}`
  }
  if (process.env.DATABASE_URL) {
    const client = await connect()
    try {
      await claimNetwork(client, chainIdOf(process.env))
    } catch (e) {
      await client.end().catch(() => {})
      throw e
    }
    try {
      await prune(client, schema)
    } catch (e) {
      // a failed prune never blocks the index; the next start prunes again
      log(`prune skipped: ${e.message}`)
    } finally {
      await client.end().catch(() => {})
    }
  }
  return `start --schema ${schema} --views-schema ${VIEWS} --port ${PORT}`
}

async function api() {
  const client = await connect()
  try {
    await claimNetwork(client, chainIdOf(process.env))
    for (let i = 0; ; i++) {
      if (await liveTarget(client, VIEWS)) break
      const candidates = (await indexSchemas(client))
        .filter((s) => ready(s.app))
        .sort((a, b) => Number(b.app.heartbeat_at) - Number(a.app.heartbeat_at))
      if (candidates[0]) {
        const from = candidates[0].schema
        log(`${VIEWS} does not exist: creating it from ${from}`)
        const r = spawnSync('./node_modules/.bin/ponder', ['db', 'create-views', '--schema', from, '--views-schema', VIEWS], {
          stdio: ['ignore', 2, 2],
        })
        if (r.status !== 0) {
          log(`create-views exited ${r.status}; retrying`)
          await sleep(5_000)
        }
        continue
      }
      if (i % 6 === 0) log(`${VIEWS} does not exist and no finished index to point it at yet: waiting for an indexer slot`)
      await sleep(5_000)
    }
  } finally {
    await client.end().catch(() => {})
  }
  return `serve --schema ${VIEWS} --port ${PORT}`
}

// run as the container entry, not when a test imports the helpers above
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    out(ROLE === 'api' ? await api() : await indexer())
  } catch (e) {
    log(e.message)
    process.exit(1)
  }
}
