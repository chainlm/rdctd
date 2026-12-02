# @ballast/keeper

The price updater. It keeps the opening tick of every registered quote near one target opening market cap in USD as
prices move, with a dedicated key that the owner registers as `priceUpdater`. That key signs exactly two kinds of
transaction: `LaunchFactory.setQuoteStartTick(quote, tick, expectedRevision)` for one quote and
`batchSetQuoteStartTicks([{quoteToken, newStartTickToken0Frame, expectedRevision}, …])` (sorted by address) for
several. No database, no public port, state in memory; off by default (`KEEPER_DRY_RUN=1`).

## Schedule

Once a day, at `KEEPER_DAILY_AT_UTC` (00:00 UTC), every quote goes to its nearest tick at the target, all in one
transaction. A quote already on its nearest tick is left alone, so a dollar stablecoin priced `fixedUsd` is written at
most once (when it was registered off its nearest tick) and never again. Between runs the opening market cap may
drift: only a quote that leaves the wide `KEEPER_DEVIATION_BPS` band (50% by default, so in practice the daily run is the only write) is written at once, and then every other
quote off its nearest tick rides along in the same transaction (`KEEPER_RECENTER_BPS`). A launch right after the
daily run opens within half a tick spacing (about 1%) of the target, and within the wide band at worst; a normal day
is one transaction or none.

The daily run is owed from the start: a fresh process (a deploy, a restart) re-centres once its min gap has passed,
and a run time the keeper slept through is made up at the next cycle. A run that cannot finish (the min gap after a
start, a price jump waiting for confirmation, a failed or too-expensive transaction) stays pending and is retried every
cycle until it completes. `KEEPER_DAILY_AT_UTC=off` leaves only the band; `KEEPER_RECENTER_BPS` equal to
`KEEPER_DEVIATION_BPS` turns the ride-along off.

## Which quotes

Every registered quote, unless `KEEPER_QUOTES` lists some or `KEEPER_SKIP_QUOTES` leaves some out. ETH (and the
deployment's WETH) are always looked at; the rest come from the indexer's `/quotes` (the factory's registry is not
enumerable). The indexer's list is only a hint: each quote is confirmed on chain (`quoteConfig`, `quoteRevision`) in
the cycle's multicall before anything is written, and a quote the chain says is unregistered is left alone, quietly.
Adding a pair needs nothing here: register it on the factory, give it a price source in the indexer if it has none
(`QUOTE_PRICES`), and the next cycle picks it up (and waits one `KEEPER_MIN_GAP_S` before its first write).

USD per whole unit, per quote:

| Quote | Price |
| --- | --- |
| ETH, WETH | ETH/USD: Chainlink on Ethereum mainnet and Coinbase spot, agreeing within 2% (mean) |
| `fixedUsd` in `KEEPER_QUOTE_OVERRIDES` | that constant (a dollar stablecoin: 1) |
| indexer `priceKind: "usd"` (once the API serves it) | 1 |
| anything else | the indexer's `ethPerUnitWei` × Chainlink's ETH/USD (the figure the site shows) |

An indexer price is used only while the indexer is fresh (`/lag` under `KEEPER_MAX_INDEXER_LAG_S`); a quote with no
source (`ethPerUnitWei` 0) or a stale one is refused with an alert, the others carry on.

## Cycle (every `KEEPER_INTERVAL_S`)

1. If a transaction is in flight, follow it and do nothing else.
2. The indexer's `/quotes` and `/lag` (when `INDEXER_URL` is set; a failure keeps the last list, its prices count as
   stale; alert after three in a row).
3. One multicall: `priceUpdater`, `launchSupply`, `tickSpacing`, the keeper's balance, and per quote `quoteConfig`
   and `quoteRevision`. Balance below `KEEPER_MIN_BALANCE_WEI`: alert (rate-limited).
4. Not the `priceUpdater`: idle, one alert until that changes.
5. ETH/USD (above). Otherwise the cycle is skipped.
6. `decide` per quote (pure, `src/decide.ts`), with the quote's overrides applied: hold while the opening market cap
   at the current tick is within the band of the target (`KEEPER_DEVIATION_BPS`; in the daily run
   `KEEPER_RECENTER_BPS`); else the nearest aligned tick (`startTickForMarketCap`, the same math as the admin panel),
   and an equal tick holds. When at least one quote is written outside the daily run, the in-band quotes are decided
   again with `KEEPER_RECENTER_BPS` and the ones that move ride along (logged `decision.recenter`, never sent alone). Refused, with an alert: ETH/USD outside
   `KEEPER_ETH_USD_MIN..MAX`, no or a stale price source, a quote price that moved more than `KEEPER_MAX_PRICE_JUMP_BPS`
   since the previous cycle (the next cycle confirms a real move), a move of more than `KEEPER_MAX_STEP_SPACINGS`, more
   than `KEEPER_MAX_UPDATES_PER_DAY`, a tick out of range. Refused quietly: less than `KEEPER_MIN_GAP_S` since that
   quote's last write (or since the start, or since it first appeared). An equal tick is never sent.
7. All updates of the cycle in ONE transaction (sorted by address, each with the revision just read; at most 64):
   simulated first. A batch is all-or-nothing, so a quote that makes it revert is dropped: one the error names
   (`StaleQuoteRevision`) directly, otherwise each is simulated alone. The rest are sent with a gas limit of 120,000 for
   one quote or 80,000 + 40,000 per quote for a batch (a batch of three used 75,897 on a fork), `maxFeePerGas` capped
   at `KEEPER_MAX_FEE_GWEI`; the receipt is awaited up to 60 s. One transaction in flight at a time. Dry run stops
   after the simulation.

Failures: `StaleQuoteRevision` and `QuoteNotRegistered` back that quote off for 30 min (the owner may be repricing or
changing the registry by hand); other reverts and errors back off exponentially (up to 1 h); RPC or price trouble
skips the cycle (alert after three in a row). `/health` (127.0.0.1 only) answers 503 when no cycle has completed for
three intervals.

After a deploy: `LaunchDeployLib._openingTick` floors the tick (at most one 200-tick spacing, 2.02%, under the
target), well inside the band; the first daily run (one min gap after the start) moves it to the nearest tick when the
floor landed more than half a spacing low.

## Environment

| Variable                      | Default                       | Meaning                                                  |
| ----------------------------- | ----------------------------- | -------------------------------------------------------- |
| `KEEPER_PRIVATE_KEY`          | unset (idle)                  | The dedicated price-updater key. Never logged.           |
| `RPC_URL`                     | `https://sepolia-rpc.giwa.io` | GIWA RPC (logged as its host only).                      |
| `LAUNCHPAD_NETWORK`           | `giwa-sepolia`                | `giwa` for mainnet (then `CHAIN_ID`, `EXPLORER_URL`).    |
| `CHAIN_ID`, `EXPLORER_URL`    |                               | Mainnet only, as in the other services.                  |
| `INDEXER_URL`                 | unset                         | Indexer API (`/quotes`, `/lag`); unset: ETH, WETH and `fixedUsd` quotes only. |
| `KEEPER_TARGET_MCAP_USD`      | `5000`                        | Target opening market cap, every quote.                  |
| `KEEPER_QUOTES`               | `all`                         | `all`, or a comma list of `ETH`, `WETH`, addresses.      |
| `KEEPER_SKIP_QUOTES`          | none                          | Comma list (same form) never priced.                     |
| `KEEPER_QUOTE_OVERRIDES`      | none                          | JSON per address: `targetMcapUsd`, `maxStepSpacings`, `fixedUsd`. |
| `KEEPER_INTERVAL_S`           | `300`                         | Seconds between cycles (min 10).                         |
| `KEEPER_DAILY_AT_UTC`         | `00:00`                       | Daily re-centre time (`HH:MM` UTC), or `off`.            |
| `KEEPER_DEVIATION_BPS`        | `5000`                        | Band between daily runs (150..5000).                     |
| `KEEPER_RECENTER_BPS`         | `0`                           | Re-centre band of the daily run and the ride-along (0: off the nearest tick; ≤ the band). |
| `KEEPER_MAX_STEP_SPACINGS`    | `10`                          | Largest move per write, in tick spacings.                |
| `KEEPER_MIN_GAP_S`            | `600`                         | Seconds between writes per quote, and after a start.     |
| `KEEPER_MAX_UPDATES_PER_DAY`  | `24`                          | Writes per quote per rolling 24 h.                       |
| `KEEPER_ETH_USD_MIN` / `_MAX` | `500` / `20000`               | ETH/USD outside this band is refused.                    |
| `KEEPER_MAX_PRICE_JUMP_BPS`   | `2000`                        | A quote price move per cycle above this waits a cycle.   |
| `KEEPER_MAX_INDEXER_LAG_S`    | `900`                         | An indexer further behind prices nothing.                |
| `KEEPER_MAX_FEE_GWEI`         | `1`                           | Cap on `maxFeePerGas` (fractions allowed).               |
| `L1_RPC_URLS`                 | publicnode, 1rpc.io           | ≥ 2 Ethereum mainnet RPCs for Chainlink, in order.       |
| `KEEPER_DRY_RUN`              | `1`                           | Only `0`/`false`/`no`/`off` sends transactions.          |
| `ALERT_WEBHOOK_URL`           | unset                         | https webhook; body `{ text, content }` (Slack/Discord). |
| `KEEPER_MIN_BALANCE_WEI`      | `1000000000000000`            | Low-balance alert threshold (0.001 ETH).                 |
| `KEEPER_ALERT_COOLDOWN_S`     | `21600`                       | One alert per kind per this many seconds.                |
| `PORT`, `HEALTH_HOST`         | `8080`, `127.0.0.1`           | Internal `/health`.                                      |

Invalid settings stop the process at start. Example override (BALLAST opening at $4,800 with room for bigger moves, a
stablecoin pinned at $1):

```sh
KEEPER_QUOTE_OVERRIDES='{"0x27c2c223aa4febd40ccc9c63f7e2ccc3bd92cccc":{"targetMcapUsd":4800,"maxStepSpacings":20},"0x0491d01b7baa35acfd321ba73a2d4c713fae3865":{"fixedUsd":1}}'
```

## What would it write now

Read-only, no key, nothing sent: one cycle in dry run, simulated as the factory's `priceUpdater` (or the owner while
there is none), printed as JSON (each quote's price, source, decision, and the call it would send). A fresh process
owes the day's run, so the plan shows what the daily re-centre would write now (`"daily": true`).

```sh
INDEXER_URL=https://api.ballast.exchange pnpm --filter @ballast/keeper plan
```

## Turning it on

1. Make a fresh key; fund its address with a little ETH (one quote < 120,000 gas, a batch of three ~76,000).
2. The owner wallet: `LaunchFactory.setPriceUpdater(<keeper address>)`.
3. Set `INDEXER_URL`; run with `KEEPER_DRY_RUN=1` and read the `decision` / `dry_run.would_update` log lines (or run
   the plan above first).
4. Set `KEEPER_DRY_RUN=0`. To stop it: `setPriceUpdater(0x0)` (the keeper goes idle), or stop the container.

## Development

```sh
pnpm --filter @ballast/keeper typecheck
pnpm --filter @ballast/keeper test     # the fork test runs only when anvil answers:
anvil --fork-url https://sepolia-rpc.giwa.io --chain-id 91342 --port 8591   # FORK_RPC_URL overrides
```
