# @ballast/indexer

Ponder 0.17 indexer and read-only REST API (Hono) for the Ballast v2 launchpad: tokens launched straight into their
own pool with our hook, swap taxes held in FeeEscrow, dividend trackers, creator rights and announcements.

- `ponder.config.ts`: contracts and the chain (addresses and start block from `contracts/deployments/launchpad/<chainId>.json`
  through `@ballast/sdk`; without a v2 deployment the config still builds with zero addresses and indexes nothing).
- `ponder.schema.ts`: tables. `src/index.ts`: event handlers. `src/api/index.ts`: the REST endpoints.

## Environment

| Variable | Default | |
|---|---|---|
| `PONDER_CHAIN` | `giwa-sepolia` | `giwa` = mainnet (then `GIWA_CHAIN_ID` and `GIWA_RPC_URL` are required) |
| `GIWA_SEPOLIA_RPC_URL` | public GIWA Sepolia RPC | any RPC for chain 91342, e.g. a local anvil |
| `RPC_MAX_RPS` | `20` | request cap towards the RPC |
| `DATABASE_URL` | unset = PGlite in `.ponder/` | Postgres in production |
| `RATE_LIMIT_PER_MIN` | `1200` | per client (`clientAddress`: `cf-connecting-ip` from Cloudflare, else the connecting address) |
| `BUILD_ID`, `SOURCE_ID` | | the image's commit and source hash, reported by `/lag` (`build`, `source`) |
| `INDEXING_ID` | | hash of what shapes the index (`scripts/indexing-id.sh`); names a slot's schema |
| `ROLE` | `indexer` | image entry (`scripts/indexer-entry.mjs`): `indexer` = one slot, `api` = `ponder serve` on the views schema |
| `SLOT` | `blue` | the slot (`blue`, `green`): schema `ballast_<slot>_<indexing id first 12>` |
| `INDEXER_ON` | `1` | `0` = the slot idles (only sleeps) |
| `VIEWS_SCHEMA` | `ballast_live` | the views schema the live slot points at its own schema and the API serves |
| `PONDER_SCHEMA` | | overrides a slot's schema (local runs only) |

## Run against a local anvil

The indexer resolves the chain from `PONDER_CHAIN`, so the local chain must use GIWA Sepolia's chain id:

```sh
anvil --chain-id 91342 --port 8549
# deploy the suite to it (contracts/script/DeployLaunchpad.s.sol) so that
# contracts/deployments/launchpad/91342.json holds the local addresses and startBlock, then:
pnpm --filter @ballast/sdk gen:abis   # regenerates the SDK ABIs and deployments from contracts/
GIWA_SEPOLIA_RPC_URL=http://127.0.0.1:8549 pnpm --filter @ballast/indexer dev
curl localhost:42069/lag
```

A restarted anvil starts from block 0 again: delete `apps/indexer/.ponder` so the PGlite cache does not hold the old
chain. Changing `ponder.schema.ts` makes `ponder dev` exit (75); start it again.

## Run against GIWA Sepolia

```sh
pnpm --filter @ballast/indexer codegen
pnpm --filter @ballast/indexer dev                 # PGlite, public RPC
DATABASE_URL=postgres://… pnpm --filter @ballast/indexer start --schema ballast_local
```

The first sync reads every PoolManager `Initialize` and `Swap` from the start block (the pool id cannot be filtered
up front) and keeps only our pools; `RPC_MAX_RPS` keeps it inside the public RPC's limit.

## On the server: API and two slots

The image runs as three containers (deploy/coolify/docker-compose.yml, deploy/coolify/README.md "Indexer: mavi/yeşil"):
`api` (`ponder serve --schema ballast_live`, the public API, never indexes) and two indexer slots, `indexer-blue` and
`indexer-green` (`ponder start --schema ballast_<slot>_<indexing id> --views-schema ballast_live`). Once a slot has
caught up, Ponder points the views of `ballast_live` at its schema in one transaction; the running API reads the new
data without a restart. A change outside the indexing inputs (this API in `src/api`, tests, docs, other apps) keeps the
indexing id, so the slot resumes its own schema after a restart; a change to handlers, schema, config, the SDK, the
deployments or the ponder patch gives a new id, and the deploy indexes it in the idle slot while the live one serves.
`/lag` reports which schema the data comes from (`schema`, `slot`, `indexing`).

What is in the indexing id, and a check that an API-only change keeps it:

```sh
bash scripts/indexing-id.sh --list   # the inputs
bash scripts/indexing-id.sh          # the id (staged changes count)
```

The same layout locally, against Postgres (`ponder serve` does not support PGlite):

```sh
cp ../../scripts/indexer-entry.mjs entry.mjs     # the image does this (an untracked copy: delete it afterwards)
export DATABASE_URL=postgres://…
ROLE=indexer SLOT=blue INDEXING_ID=aaaaaaaaaaaa PORT=42101 sh -c 'exec ./node_modules/.bin/ponder $(node entry.mjs)'
ROLE=api PORT=42100 sh -c 'exec ./node_modules/.bin/ponder $(node entry.mjs)'   # waits for ballast_live
curl localhost:42100/lag    # "slot":"blue","indexing":"aaaaaaaaaaaa"
```

