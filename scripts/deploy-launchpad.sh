#!/usr/bin/env bash
# Deploys the Rdctd launchpad to Base Sepolia (default) or Base: the launch suite (hook, FeeEscrow, token deployer,
# dividends, factory, announcements), SwapRouter, LaunchBuyAdapter, ShieldRouter, and the genesis launch. It uses the
# Uniswap v4 and the confidential-token contracts already on the chain. Then it regenerates the SDK.
#
#   bash scripts/deploy-launchpad.sh                      # Base Sepolia, key from .env
#   DRY_RUN=1 bash scripts/deploy-launchpad.sh            # simulate only, nothing is sent
#   SIGNER_ARGS="--account rdctd" CONFIRM_CHAIN_ID=8453 bash scripts/deploy-launchpad.sh base
#
# Env (.env; a value given in the shell wins): see .env.example, "Launchpad deploy". On Base mainnet nothing has a
# default except the chain's own contract addresses below, a raw private key is refused (keystore or hardware wallet
# through SIGNER_ARGS), and CONFIRM_CHAIN_ID=8453 must be given in the shell.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NETWORK="${1:-base-sepolia}"
die() { echo "$*" >&2; exit 1; }
# .env fills in what the shell did not set
if [[ -f "$ROOT/.env" ]]; then
  while IFS= read -r line; do
    [[ "$line" =~ ^[A-Za-z_][A-Za-z0-9_]*= ]] || continue
    name="${line%%=*}"
    [[ -n "${!name+set}" ]] && continue
    value="${line#*=}"; value="${value%%[[:space:]]#*}"; value="${value%"${value##*[![:space:]]}"}"
    export "$name=$value"
  done <"$ROOT/.env"
fi

# The same on both chains: the confidential-token wrapper factory and its common vault.
export INCO_WRAPPER_FACTORY="${INCO_WRAPPER_FACTORY:-0x6f9a0ECD77C3Dade8Dc14a507cAbABFD746575f8}"
export INCO_COMMON_VAULT="${INCO_COMMON_VAULT:-0x35A38eFec618cD1924CBf4FB84bE187323Fa7E55}"
case "$NETWORK" in
  base-sepolia)
    CHAIN=84532
    RPC="${BASE_SEPOLIA_RPC_URL:-https://sepolia.base.org}"
    export POOL_MANAGER="${POOL_MANAGER:-0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408}"
    export STATE_VIEW="${STATE_VIEW:-0x571291b572ed32ce6751a2cb2486ebee8defb9b4}"
    export QUOTER="${QUOTER:-0x4a6513c898fe1b2d0e78d3b0e0a4a151589b1cba}"
    export USDC="${USDC:-0x036CbD53842c5426634e7929541eC2318f3dCF7e}"
    export OPENING_MCAP_USD="${OPENING_MCAP_USD:-5000}"
    [[ -n "${DEPLOYER_PRIVATE_KEY:-}" || -n "${SIGNER_ARGS:-}" ]] || die "set DEPLOYER_PRIVATE_KEY or SIGNER_ARGS"
    ;;
  base)
    CHAIN=8453
    RPC="${BASE_RPC_URL:-https://mainnet.base.org}"
    [[ "${CONFIRM_CHAIN_ID:-}" == "8453" ]] || die "mainnet: pass CONFIRM_CHAIN_ID=8453 in the shell"
    [[ -n "${SIGNER_ARGS:-}" ]] || die "mainnet: SIGNER_ARGS is required (\"--account <keystore>\" or \"--ledger\"); a raw key is not accepted"
    [[ "$SIGNER_ARGS" != *--private-key* ]] || die "mainnet: a raw key is not accepted"
    export POOL_MANAGER="${POOL_MANAGER:-0x498581fF718922c3f8e6A244956aF099B2652b2b}"
    export STATE_VIEW="${STATE_VIEW:-0xA3c0c9b65baD0b08107Aa264b0f3dB444b867A71}"
    export QUOTER="${QUOTER:-0x0d5e0F971ED27FBfF6c2837bf31316121532048D}"
    export USDC="${USDC:-0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913}"
    for v in TREASURY_ADDRESS ADMIN_ADDRESS PRICE_UPDATER_ADDRESS OPENING_MCAP_USD SANCTIONS_ORACLE LAUNCH_ENABLED GENESIS_NAME GENESIS_SYMBOL; do
      [[ -n "${!v:-}" ]] || die "mainnet: $v is required"
    done
    ;;
  *) die "usage: deploy-launchpad.sh [base-sepolia|base]" ;;
esac
[[ -n "${DEPLOYER_ADDRESS:-}" ]] || die "DEPLOYER_ADDRESS is not set"
[[ "$(cast chain-id --rpc-url "$RPC")" == "$CHAIN" ]] || die "the RPC is not chain $CHAIN"
export TREASURY_ADDRESS="${TREASURY_ADDRESS:-$DEPLOYER_ADDRESS}"

# ETH/USD for the opening tick: Chainlink's ETH/USD on Base mainnet (8 decimals), unless given
if [[ -z "${ETH_USD:-}" ]]; then
  ANSWER="$(cast call 0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70 'latestRoundData()(uint80,int256,uint256,uint256,uint80)' \
    --rpc-url "${BASE_RPC_URL:-https://mainnet.base.org}" | sed -n 2p | awk '{print $1}')"
  [[ "$ANSWER" =~ ^[0-9]+$ ]] || die "could not read ETH/USD; set ETH_USD (whole USD)"
  ETH_USD=$((ANSWER / 100000000))
fi
export ETH_USD
echo "network $NETWORK ($CHAIN), ETH/USD $ETH_USD, opening market cap $OPENING_MCAP_USD USD"
echo "owner ${ADMIN_ADDRESS:-$DEPLOYER_ADDRESS}, treasury $TREASURY_ADDRESS, price updater ${PRICE_UPDATER_ADDRESS:-none}"
echo "sanctions oracle ${SANCTIONS_ORACLE:-none (check off)}"

BAL=$(cast balance "$DEPLOYER_ADDRESS" --rpc-url "$RPC")
echo "deployer $DEPLOYER_ADDRESS balance $(cast from-wei "$BAL") ETH"
[[ "$BAL" != "0" || "${DRY_RUN:-0}" == "1" ]] || die "fund the deployer first"

SIGNER=()
if [[ -n "${SIGNER_ARGS:-}" ]]; then read -r -a SIGNER <<<"$SIGNER_ARGS"; else SIGNER=(--private-key "$DEPLOYER_PRIVATE_KEY"); fi
ARGS=(script/DeployLaunchpad.s.sol:DeployLaunchpad --rpc-url "$RPC" --sender "$DEPLOYER_ADDRESS" "${SIGNER[@]}")
cd "$ROOT/contracts"
OUT="deployments/launchpad/$CHAIN.json"
mkdir -p deployments/launchpad
if [[ "${DRY_RUN:-0}" == "1" ]]; then
  # the simulation writes the deployment file too: with addresses that do not exist, so it is put back as it was
  KEEP="$(mktemp)"; HAD=0
  if [[ -f "$OUT" ]]; then cp "$OUT" "$KEEP"; HAD=1; fi
  restore() { if [[ "$HAD" == "1" ]]; then cp "$KEEP" "$OUT"; else rm -f "$OUT"; fi; rm -f "$KEEP"; }
  trap restore EXIT
  forge script "${ARGS[@]}" | grep -E '^  (factory|genesis|shieldRouter|ETH opening tick)|^Error|Script ran|Estimated' || true
  echo "DRY_RUN=1: simulated only, nothing was sent and $OUT is unchanged"
  exit 0
fi
forge script "${ARGS[@]}" --broadcast --slow
cd "$ROOT" && pnpm --filter @rdctd/sdk gen:abis
echo "launchpad deployed: contracts/deployments/launchpad/$CHAIN.json"
if [[ -n "${ADMIN_ADDRESS:-}" && "$(echo "$ADMIN_ADDRESS" | tr '[:upper:]' '[:lower:]')" != "$(echo "$DEPLOYER_ADDRESS" | tr '[:upper:]' '[:lower:]')" ]]; then
  echo "ownership is pending: $ADMIN_ADDRESS must call acceptOwnership() on the factory"
fi
echo "next: bash scripts/verify-launchpad.sh $CHAIN, then commit contracts/deployments and packages/sdk/src/generated"
