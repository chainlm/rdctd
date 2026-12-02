#!/usr/bin/env bash
# A local playground: an anvil fork of Base Sepolia with the launchpad deployed and a few launches and trades on it,
# so the indexer and the site can be developed against the real Uniswap v4 and confidential-token contracts without
# a deployment or test ETH.
#
#   bash scripts/dev-fork.sh           # start the fork, deploy, seed; prints how to start the indexer and the site
#   bash scripts/dev-fork.sh stop      # stop the fork and remove its deployment file
#
# While the fork is up, contracts/deployments/launchpad/84532.json and packages/sdk/src/generated/deployments.ts hold
# the FORK's addresses. Never commit them in that state: `stop` puts both back (to the committed versions).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${DEV_FORK_PORT:-8591}"
RPC="http://127.0.0.1:$PORT"
DEP="contracts/deployments/launchpad/84532.json"
GEN="packages/sdk/src/generated/deployments.ts"
cd "$ROOT"

stop() {
  pkill -f "anvil --fork-url .* --port $PORT" 2>/dev/null || true
  # back to what the repository holds (the real testnet deployment once there is one, nothing before)
  if git ls-files --error-unmatch "$DEP" >/dev/null 2>&1; then git checkout -- "$DEP"; else rm -f "$DEP"; fi
  git checkout -- "$GEN"
  rm -rf apps/indexer/.ponder
  echo "fork stopped; $DEP and $GEN are back to the committed versions"
}
if [[ "${1:-}" == "stop" ]]; then stop; exit 0; fi

if [[ -n "$(git status --porcelain -- "$DEP" "$GEN")" ]]; then
  echo "$DEP or $GEN has uncommitted changes: commit or discard them first (or run: bash scripts/dev-fork.sh stop)" >&2
  exit 1
fi
if cast chain-id --rpc-url "$RPC" >/dev/null 2>&1; then echo "something already answers on $RPC (bash scripts/dev-fork.sh stop)" >&2; exit 1; fi

LOG="${TMPDIR:-/tmp}/rdctd-dev-fork.log"
anvil --fork-url "${BASE_SEPOLIA_RPC_URL:-https://sepolia.base.org}" --chain-id 84532 --port "$PORT" >"$LOG" 2>&1 &
for _ in $(seq 1 30); do cast chain-id --rpc-url "$RPC" >/dev/null 2>&1 && break; sleep 1; done
cast chain-id --rpc-url "$RPC" >/dev/null || { echo "anvil did not start (see $LOG)" >&2; exit 1; }

# a throwaway deployer that exists only on this fork
read -r ADDR KEY < <(cast wallet new --json | python3 -I -c 'import json,sys; d=json.load(sys.stdin)[0]; print(d["address"], d["private_key"])')
cast rpc anvil_setBalance "$ADDR" 0x56BC75E2D63100000 --rpc-url "$RPC" >/dev/null
env -u SIGNER_ARGS BASE_SEPOLIA_RPC_URL="$RPC" DEPLOYER_ADDRESS="$ADDR" DEPLOYER_PRIVATE_KEY="$KEY" TREASURY_ADDRESS="$ADDR" \
  ADMIN_ADDRESS="$ADDR" PRICE_UPDATER_ADDRESS="" bash scripts/deploy-launchpad.sh >"${LOG%.log}-deploy.log" 2>&1 \
  || { echo "deploy failed (see ${LOG%.log}-deploy.log)" >&2; stop; exit 1; }
# past the genesis launch's anti-snipe window
cast rpc evm_increaseTime 120 --rpc-url "$RPC" >/dev/null && cast rpc evm_mine --rpc-url "$RPC" >/dev/null
(cd apps/web && RPC_URL="$RPC" node --experimental-strip-types --disable-warning=ExperimentalWarning scripts/dev-seed.mts)

cat <<MSG

fork ready on $RPC (owner and treasury: $ADDR)
  indexer:  cd apps/indexer && BASE_SEPOLIA_RPC_URL=$RPC pnpm dev
  site:     cd apps/web && NEXT_PUBLIC_RPC_URL=$RPC pnpm dev
  stop:     bash scripts/dev-fork.sh stop
MSG
