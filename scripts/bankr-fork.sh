#!/usr/bin/env bash
# A local copy of Base mainnet (anvil fork, chain id 8453) for building and testing Rdctd on Bankr's live contracts:
# Bankr runs on no testnet, so this is where the launchpad, the site and the indexer are tried before Base itself.
#
#   bash scripts/bankr-fork.sh          start on :8593 (BANKR_FORK_PORT), forked from BASE_FORK_RPC
#                                       (default: Blast's public Base endpoint. A fork keeps asking for the state of an
#                                       older block: publicnode refuses that, the official endpoint and dRPC rate-limit
#                                       it after a while; with a paid RPC, pass it here)
#   bash scripts/bankr-fork.sh stop
#
# Then: pnpm --filter @rdctd/sdk bankr register | configure | show | trial | fork-deploy
# (packages/sdk/scripts/bankr-launchpad.mts). `stop` also removes the fork-only deployment file fork-deploy writes.
# Nothing persists: a restart forks the chain again from its head.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${BANKR_FORK_PORT:-8593}"
RPC="${BASE_FORK_RPC:-https://base-mainnet.public.blastapi.io}"
LOG="${TMPDIR:-/tmp}/rdctd-bankr-fork.log"

if [[ "${1:-start}" == "stop" ]]; then
  pkill -f "anvil .*--port $PORT" && echo "stopped" || echo "not running"
  # the fork-only deployment file of `bankr-launchpad.mts fork-deploy`, never the real one
  DEP="$ROOT/contracts/deployments/launchpad/8453.json"
  if [[ -f "$DEP" ]] && grep -q "LOCAL FORK ONLY" "$DEP"; then
    rm "$DEP"
    (cd "$ROOT" && git checkout -q -- packages/sdk/src/generated/deployments.ts 2>/dev/null || node packages/sdk/scripts/gen.mjs >/dev/null)
    echo "removed the fork deployment file"
  fi
  exit 0
fi
if cast chain-id --rpc-url "http://127.0.0.1:$PORT" >/dev/null 2>&1; then
  echo "already running on :$PORT"
  exit 0
fi
# a block every second: mining on demand stalls while the fork fetches state from a slow public RPC
anvil --fork-url "$RPC" --chain-id 8453 --port "$PORT" --block-time 1 --silent >"$LOG" 2>&1 &
for _ in $(seq 1 30); do
  if cast chain-id --rpc-url "http://127.0.0.1:$PORT" >/dev/null 2>&1; then
    echo "Base fork on http://127.0.0.1:$PORT at block $(cast block-number --rpc-url "http://127.0.0.1:$PORT") (log $LOG)"
    # the trial's router: our generic v4 SwapRouter
    [[ -f "$ROOT/contracts/out/SwapRouter.sol/SwapRouter.json" ]] || (cd "$ROOT/contracts" && forge build --skip test --skip script >/dev/null)
    exit 0
  fi
  sleep 1
done
echo "the fork did not start; see $LOG" >&2
exit 1
