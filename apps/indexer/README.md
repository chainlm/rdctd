# @rdctd/indexer

Ponder 0.17 indexer and read-only REST API (Hono) for the Rdctd launchpad on Base: tokens launched straight into
their own pool with our hook, swap taxes held in FeeEscrow, dividend trackers, creator rights, announcements, and
what moves into and out of the confidential layer (wraps, unwraps, the wrapped supply per token).

The chain's shared PoolManager is not subscribed to: its Swap and Initialize logs are every Uniswap v4 pool's. The
handlers follow the hook's own logs and read the PoolManager log each belongs to out of that transaction's receipt
(`src/receipt.ts`), one `eth_getTransactionReceipt` per launch or trade.

- `ponder.config.ts`: contracts and the chain (addresses and start block from `contracts/deployments/launchpad/<chainId>.json`
  through `@rdctd/sdk`; without a deployment the config still builds with zero addresses and indexes nothing).
- `ponder.schema.ts`: tables. `src/index.ts`: event handlers. `src/api/index.ts`: the REST endpoints.

## Environment

| Variable | Default | |
|---|---|---|
| `PONDER_CHAIN` | `base-sepolia` | `base` = mainnet |
| `BASE_SEPOLIA_RPC_URL` / `BASE_RPC_URL` | the chain's public RPC | one or several (comma separated, in order of preference); a local anvil fork works |
| `PRICE_RPC_URL` | public Base mainnet RPC | where Chainlink's ETH/USD is read (USDC-quoted launches) |
| `QUOTE_PRICES` | | extra price sources per quote asset (`src/quotes.ts`) |
| `RPC_MAX_RPS` | `20` | request cap towards the RPC |
| `DATABASE_URL` | unset = PGlite in `.ponder/` | Postgres in production |
| `RATE_LIMIT_PER_MIN` | `1200` | per client (`clientAddress`: `cf-connecting-ip` from Cloudflare, else the connecting address) |
| `BUILD_ID`, `SOURCE_ID` | | the image's commit and source hash, reported by `/lag` (`build`, `source`) |
| `INDEXING_ID` | | hash of what shapes the index (`scripts/indexing-id.sh`); names a slot's schema |
| `ROLE` | `indexer` | image entry (`scripts/indexer-entry.mjs`): `indexer` = one slot, `api` = `ponder serve` on the views schema |
| `SLOT` | `blue` | the slot (`blue`, `green`): schema `rdctd_<slot>_<indexing id first 12>` |
| `INDEXER_ON` | `1` | `0` = the slot idles (only sleeps) |
| `VIEWS_SCHEMA` | `rdctd_live` | the views schema the live slot points at its own schema and the API serves |
| `PONDER_SCHEMA` | | overrides a slot's schema (local runs only) |

## Run against a local anvil

The indexer resolves the chain from `PONDER_CHAIN`, so the local chain must use Base Sepolia's chain id (84532), e.g. `anvil --fork-url https://sepolia.base.org --chain-id 84532`:

```sh
anvil --chain-id 91342 --port 8549
# deploy the suite to it (contracts/script/DeployLaunchpad.s.sol) so that
# contracts/deployments/launchpad/91342.json holds the local addresses and startBlock, then:
pnpm --filter @rdctd/sdk gen:abis   # regenerates the SDK ABIs and deployments from contracts/
BASE_SEPOLIA_RPC_URL=http://127.0.0.1:8549 pnpm --filter @rdctd/indexer dev
curl localhost:42069/lag
```

A restarted anvil starts from block 0 again: delete `apps/indexer/.ponder` so the PGlite cache does not hold the old
chain. Changing `ponder.schema.ts` makes `ponder dev` exit (75); start it again.

## Run against Base Sepolia

```sh
pnpm --filter @rdctd/indexer codegen
pnpm --filter @rdctd/indexer dev                 # PGlite, public RPC
DATABASE_URL=postgres://… pnpm --filter @rdctd/indexer start --schema rdctd_local
```

The first sync reads every PoolManager `Initialize` and `Swap` from the start block (the pool id cannot be filtered
up front) and keeps only our pools; `RPC_MAX_RPS` keeps it inside the public RPC's limit.

## On the server: API and two slots

The image runs as three containers (deploy/coolify/docker-compose.yml, deploy/coolify/README.md "Indexer: mavi/yeşil"):
`api` (`ponder serve --schema rdctd_live`, the public API, never indexes) and two indexer slots, `indexer-blue` and
`indexer-green` (`ponder start --schema rdctd_<slot>_<indexing id> --views-schema rdctd_live`). Once a slot has
caught up, Ponder points the views of `rdctd_live` at its schema in one transaction; the running API reads the new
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
ROLE=api PORT=42100 sh -c 'exec ./node_modules/.bin/ponder $(node entry.mjs)'   # waits for rdctd_live
curl localhost:42100/lag    # "slot":"blue","indexing":"aaaaaaaaaaaa"
```

