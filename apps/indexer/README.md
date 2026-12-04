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

## Launches on Bankr (Base)

On Base the launchpad runs on Bankr's contracts (docs/DECISIONS.md, "Bankr'a geçiş"). The deployment file
(`contracts/deployments/launchpad/8453.json`) then names `bankrLaunchpadId`, `bankrFactory` and `bankrLedger`, Bankr's
hook as `hook`, and zero for every key of our own launchpad. `src/bankr.ts` fills the same tables as `src/index.ts`, so
the API and the site read both alike:

- `BankrFactory:TokenLaunched` arrives for every launch on every Bankr launchpad (the id is not an indexed argument);
  only ours becomes a token row, with its fees read from the chain at that block through Bankr's SDK. The launch
  transaction's earlier logs (the mint, the creator's first buy) are replayed from its receipt once the row exists.
- `BankrToken:Transfer` (every Bankr coin; only ours kept): holders, burns, wraps into Inco's vault.
- `BankrLedger:SwapFee` (every Bankr swap; only our pools kept): the trade, with amounts from the PoolManager's Swap in
  the same receipt, and the fee split: Bankr's cut, the holders' share, and the remainder divided into the platform's
  share at the trading rate, its share of the anti-snipe surplus, and the creator's rest.

Following every Bankr launch and swap is cheap at today's volume (about 3 launches and 28 swaps an hour on Base,
measured 2026-12-04). Tried end to end on a fork of Base:
`bash scripts/bankr-fork.sh`, then `pnpm --filter @rdctd/sdk bankr register | configure | fork-deploy`, the indexer
with `PONDER_CHAIN=base BASE_RPC_URL=http://127.0.0.1:8593 PORT=42071`, and
`node --experimental-strip-types packages/sdk/scripts/bankr-fork-e2e.mts`: trades, holders, the private supply and
the platform's fees all equal the chain (the fees to the wei of what Bankr's ledger owes).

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

The image runs as three containers (deploy/docker-compose.yml, deploy/docker-compose.yml):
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

