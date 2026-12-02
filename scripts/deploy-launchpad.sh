#!/usr/bin/env bash
# Deploys the Ballast launchpad to GIWA Sepolia (91342) with the deployer key from .env: the launch suite (hook,
# FeeEscrow, token deployer, dividends, factory, announcements), our SwapRouter + LaunchBuyAdapter, the DojangGate,
# and BALLAST as the genesis launch. Reuses the Uniswap v4 PoolManager / StateView / V4Quoter already on GIWA Sepolia
# (set POOL_MANAGER="" to deploy fresh ones). Then regenerates the SDK. Commit and push the new addresses: CI builds
# the images and the server is redeployed from Coolify (README, "Sunucu").
#
# Env (.env): DEPLOYER_PRIVATE_KEY, DEPLOYER_ADDRESS; optional TREASURY_ADDRESS, ADMIN_ADDRESS (default: deployer),
# PRICE_UPDATER_ADDRESS (the tick re-peg bot; default none), ETH_USD (whole USD, default 3000), OPENING_MCAP_USD
# (default 5000), PINATA_JWT (the logo is pinned fresh each deploy; or pass BALLAST_LOGO yourself), BALLAST_CONTRACT_URI,
# GIWA_SEPOLIA_RPC_URL.
# Mainnet has its own script: scripts/deploy-launchpad-mainnet.sh.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
set -a; source "$ROOT/.env"; set +a
RPC="${GIWA_SEPOLIA_RPC_URL:-https://sepolia-rpc.giwa.io}"
[[ "$(cast chain-id --rpc-url "$RPC")" == "91342" ]] || { echo "RPC is not GIWA Sepolia"; exit 1; }

export TREASURY_ADDRESS="${TREASURY_ADDRESS:-$DEPLOYER_ADDRESS}"
# the Uniswap v4 we already run on GIWA Sepolia
export POOL_MANAGER="${POOL_MANAGER-0xc1A171a22F5Ad75F6251F0d4E6abe281EfdF3216}"
export STATE_VIEW="${STATE_VIEW-0xb4DF17162463aF6BBABf2F6d67E15A6aaeEE8BeE}"
export QUOTER="${QUOTER-0x22F288b01b55089a4d81ccdCD8A410FDb726ec85}"
# the logo is uploaded fresh to the current Pinata account on every deploy (scripts/pin-logo.sh); an old CID is never reused
if [[ -z "${BALLAST_LOGO:-}" ]]; then
  BALLAST_LOGO="$(bash "$ROOT/scripts/pin-logo.sh")"
  echo "logo pinned: $BALLAST_LOGO"
fi
export BALLAST_LOGO
export ETH_USD="${ETH_USD:-3000}" OPENING_MCAP_USD="${OPENING_MCAP_USD:-5000}"

BAL=$(cast balance "$DEPLOYER_ADDRESS" --rpc-url "$RPC")
echo "deployer $DEPLOYER_ADDRESS balance $(cast from-wei "$BAL") ETH on GIWA Sepolia"
[[ "$BAL" != "0" ]] || { echo "fund the deployer first (GIWA Sepolia faucet)"; exit 1; }

cd "$ROOT/contracts"
forge script script/DeployLaunchpad.s.sol:DeployLaunchpad --rpc-url "$RPC" --private-key "$DEPLOYER_PRIVATE_KEY" --broadcast --slow
cd "$ROOT" && pnpm --filter @ballast/sdk gen:abis
echo "launchpad deployed: contracts/deployments/launchpad/91342.json"
if [[ -n "${ADMIN_ADDRESS:-}" && "$(echo "$ADMIN_ADDRESS" | tr '[:upper:]' '[:lower:]')" != "$(echo "$DEPLOYER_ADDRESS" | tr '[:upper:]' '[:lower:]')" ]]; then
  echo "ownership is pending: $ADMIN_ADDRESS must call acceptOwnership() on the factory"
fi

# The indexer follows the new addresses and the web app inlines them at build time: both need new images.
echo "next: commit contracts/deployments and packages/sdk/src/generated, push (CI builds the images), then Redeploy in Coolify"
