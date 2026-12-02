#!/usr/bin/env bash
# Publishes the source of every launchpad contract of a deployment (on Sourcify, which its Blockscout explorer reads):
#
#   EXPLORER_URL=https://explorer.example bash scripts/verify-launchpad.sh <chainId>
#   DRY_RUN=1 bash scripts/verify-launchpad.sh 84532          # prints the commands, submits nothing
#
# Reads contracts/deployments/launchpad/<chainId>.json and covers the contracts created inside other contracts too
# (LaunchValidation by the factory, the genesis token by the token deployer) and the linked LaunchOperations library. The
# constructor arguments come from the chain: the creation bytecode the explorer recorded (or, for a contract created
# by a transaction of its own, that transaction's input) minus the locally compiled creation code. The local code is
# compared with the recorded one first, so a checkout that is not the deployed commit is reported instead of submitted.
#
# Idempotent: contracts the explorer already shows as verified are skipped. A failure does not stop the others; the
# summary at the end lists each contract and the exit code is 1 if any failed. Nothing here needs a key.
#
# Env: EXPLORER_URL (the chain's Blockscout; defaults for Base 8453 and Base Sepolia 84532);
#   RPC_URL (needed only when the explorer has no creation bytecode; same defaults);
#   VERIFIER (default sourcify): where the source is submitted. Sourcify needs no key and Blockscout shows what it
#   holds; `blockscout` submits to the explorer's own API, which refuses back-to-back requests without an API key;
#   VERIFY_PAUSE_S (default 20): seconds between two submissions; the public explorer API limits requests and answers
#   "Too many requests" when contracts are sent back to back;
#   INCLUDE_V4=1 also verifies poolManager / stateView / quoter (only on a chain where we deployed our own Uniswap v4;
#   on Base and Base Sepolia they are the canonical deployment); DRY_RUN=1;
#   FOUNDRY_OUT / FOUNDRY_CACHE_PATH (default: a temporary directory, so the checkout is not touched).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
die() { echo "$*" >&2; exit 1; }
[[ $# -eq 1 && "$1" =~ ^[0-9]+$ ]] || die "usage: verify-launchpad.sh <chainId>"
CHAIN="$1"
DEP="$ROOT/contracts/deployments/launchpad/$CHAIN.json"
[[ -f "$DEP" ]] || die "no deployment file $DEP"
command -v jq >/dev/null || die "jq is required"
case "$CHAIN" in
  8453) EXPLORER_URL="${EXPLORER_URL:-https://base.blockscout.com}"; RPC_URL="${RPC_URL:-https://mainnet.base.org}" ;;
  84532) EXPLORER_URL="${EXPLORER_URL:-https://base-sepolia.blockscout.com}"; RPC_URL="${RPC_URL:-https://sepolia.base.org}" ;;
esac
[[ -n "${EXPLORER_URL:-}" ]] || die "set EXPLORER_URL (the Blockscout explorer of chain $CHAIN)"
EXPLORER_URL="${EXPLORER_URL%/}"
[[ "$(jq -r .chainId "$DEP")" == "$CHAIN" ]] || die "$DEP is not for chain $CHAIN"
TMP_BASE="${TMPDIR:-/tmp}"
export FOUNDRY_OUT="${FOUNDRY_OUT:-${TMP_BASE%/}/rdctd-verify/out}"
export FOUNDRY_CACHE_PATH="${FOUNDRY_CACHE_PATH:-${TMP_BASE%/}/rdctd-verify/cache}"

# JSON key -> source:Contract. The deploy script writes every one of these keys.
TARGETS="operationsLib src/launchpad/LaunchOperations.sol:LaunchOperations
hook src/launchpad/LaunchHook.sol:LaunchHook
escrow src/launchpad/FeeEscrow.sol:FeeEscrow
tokenDeployer src/launchpad/LaunchTokenDeployer.sol:LaunchTokenDeployer
claimHelper src/launchpad/DividendClaimHelper.sol:DividendClaimHelper
dividendImpl src/launchpad/Dividend.sol:Dividend
dividendDeployer src/launchpad/DividendDeployer.sol:DividendDeployer
factory src/launchpad/LaunchFactory.sol:LaunchFactory
launchValidation src/launchpad/LaunchValidation.sol:LaunchValidation
announcements src/launchpad/AnnouncementRegistry.sol:AnnouncementRegistry
swapRouter src/launchpad/periphery/SwapRouter.sol:SwapRouter
launchBuyAdapter src/launchpad/periphery/LaunchBuyAdapter.sol:LaunchBuyAdapter
shieldRouter src/launchpad/periphery/ShieldRouter.sol:ShieldRouter
genesis src/launchpad/LaunchToken.sol:LaunchToken"
if [[ "${INCLUDE_V4:-0}" == "1" ]]; then
  TARGETS+="
poolManager lib/v4-periphery/lib/v4-core/src/PoolManager.sol:PoolManager
stateView lib/v4-periphery/src/lens/StateView.sol:StateView
quoter lib/v4-periphery/src/lens/V4Quoter.sol:V4Quoter"
fi
LIB_ADDR="$(jq -r '.operationsLib // empty' "$DEP")"
LIBRARIES="src/launchpad/LaunchOperations.sol:LaunchOperations:$LIB_ADDR"

echo "compiling (out: $FOUNDRY_OUT)"
cd "$ROOT/contracts"
BUILD_ARGS=(--skip test)
[[ "${INCLUDE_V4:-0}" == "1" ]] || BUILD_ARGS+=(--skip script) # the deploy script is what pulls the v4 contracts in
forge build "${BUILD_ARGS[@]}" >/dev/null 2>&1 || die "forge build failed: run it to see why"

api() { curl -sS --fail --max-time 30 "$EXPLORER_URL/api/v2/$1"; }

# the creation bytecode as deployed (constructor arguments appended), from the explorer, else the creation tx input
creation_code() {
  local addr="$1" code tx to input
  code="$(api "smart-contracts/$addr" 2>/dev/null | jq -r '.creation_bytecode // empty')" || code=""
  if [[ "$code" =~ ^0x[0-9a-fA-F]+$ ]]; then echo "$code"; return; fi
  [[ -n "${RPC_URL:-}" ]] || return 1
  tx="$(api "addresses/$addr" | jq -r '.creation_transaction_hash // .creation_tx_hash // empty')" || return 1
  [[ -n "$tx" ]] || return 1
  to="$(cast tx "$tx" to --rpc-url "$RPC_URL" 2>/dev/null || true)"
  input="$(cast tx "$tx" input --rpc-url "$RPC_URL")" || return 1
  # a contract creation carries the init code; the canonical CREATE2 factory takes a 32-byte salt first
  if [[ -z "$to" || "$to" == "null" || "$to" == "0x" ]]; then echo "$input"
  elif [[ "$(echo "$to" | tr '[:upper:]' '[:lower:]')" == "0x4e59b44847b379578588920ca78fbf26c0b4956c" ]]; then echo "0x${input:66}"
  else return 1; fi
}

# prints the constructor arguments (0x… possibly empty), or fails when the local code is not the deployed code
ctor_args() {
  local artifact="$1" deployed="$2"
  python3 -I - "$artifact" "$deployed" "$LIB_ADDR" <<'PY'
import json, sys
art, deployed, lib = sys.argv[1], sys.argv[2].lower(), sys.argv[3].lower()
a = json.load(open(art))
local = a["bytecode"]["object"].lower()
local = local[2:] if local.startswith("0x") else local
deployed = deployed[2:] if deployed.startswith("0x") else deployed
# link the library placeholders (positions are byte offsets in the creation code)
for refs in a["bytecode"].get("linkReferences", {}).values():
    for spots in refs.values():
        for s in spots:
            start = s["start"] * 2
            local = local[:start] + lib.removeprefix("0x") + local[start + s["length"] * 2:]
if len(deployed) < len(local) or deployed[:len(local)] != local:
    sys.exit("local creation code differs from the deployed one (not the deployed commit, or other compiler settings)")
print("0x" + deployed[len(local):])
PY
}

OK=() SKIP=() FAIL=()
while read -r key target; do
  addr="$(jq -r --arg k "$key" '.[$k] // empty' "$DEP")"
  if [[ -z "$addr" || "$addr" == "0x0000000000000000000000000000000000000000" ]]; then SKIP+=("$key (not in the deployment)"); continue; fi
  name="${target##*:}"
  file="$(basename "${target%%:*}")"
  artifact="$FOUNDRY_OUT/$file/$name.json"
  echo "== $key $addr $name"
  verified="$(api "smart-contracts/$addr" 2>/dev/null | jq -r '.is_verified // false' 2>/dev/null || echo false)"
  if [[ "$verified" == "true" ]]; then echo "   already verified"; SKIP+=("$key (already verified)"); continue; fi
  [[ -f "$artifact" ]] || { echo "   no local artifact $artifact"; FAIL+=("$key (not compiled)"); continue; }
  if ! deployed="$(creation_code "$addr")"; then echo "   cannot read its creation bytecode"; FAIL+=("$key (no creation bytecode)"); continue; fi
  if ! args="$(ctor_args "$artifact" "$deployed" 2>&1)"; then echo "   $args"; FAIL+=("$key (code differs)"); continue; fi
  if [[ "${VERIFIER:-sourcify}" == "blockscout" ]]; then
    cmd=(forge verify-contract "$addr" "$target" --chain "$CHAIN" --verifier blockscout --verifier-url "$EXPLORER_URL/api/" --watch)
    [[ "$args" == "0x" ]] || cmd+=(--constructor-args "$args")
  else
    # Sourcify reads the constructor arguments from the chain itself
    cmd=(forge verify-contract "$addr" "$target" --chain "$CHAIN" --verifier sourcify --watch)
  fi
  if jq -e '.bytecode.linkReferences | length > 0' "$artifact" >/dev/null; then cmd+=(--libraries "$LIBRARIES"); fi
  if [[ "${DRY_RUN:-0}" == "1" ]]; then
    echo "   (cd contracts && $(printf '%q ' "${cmd[@]}"))"
    OK+=("$key (dry run, constructor args ${#args} chars)")
    continue
  fi
  if "${cmd[@]}" </dev/null; then OK+=("$key"); else FAIL+=("$key (forge verify-contract failed)"); fi
  sleep "${VERIFY_PAUSE_S:-20}"
done <<<"$TARGETS"

echo
echo "== summary, chain $CHAIN, $EXPLORER_URL"
for s in ${OK[@]+"${OK[@]}"}; do echo "ok    $s"; done
for s in ${SKIP[@]+"${SKIP[@]}"}; do echo "skip  $s"; done
for s in ${FAIL[@]+"${FAIL[@]}"}; do echo "FAIL  $s"; done
[[ ${#FAIL[@]} -eq 0 ]] || exit 1
