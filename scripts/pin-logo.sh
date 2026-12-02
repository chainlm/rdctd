#!/usr/bin/env bash
# Pins the BALLAST logo to the Pinata account that owns the site's gateway and prints its ipfs:// link.
# Every deploy uploads the logo fresh: the dedicated gateway only serves content pinned in its own account and the
# genesis metadata is immutable, so a CID from an older account would leave the platform token without a logo.
#
#   PINATA_JWT=… bash scripts/pin-logo.sh [path/to/logo.png]      # default brand/x/ballast-pfp.png
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FILE="${1:-$ROOT/brand/x/ballast-pfp.png}"
[[ -n "${PINATA_JWT:-}" ]] || { echo "PINATA_JWT is not set" >&2; exit 1; }
[[ -f "$FILE" ]] || { echo "logo file not found: $FILE" >&2; exit 1; }
# the header goes in on stdin, so the JWT is not visible in the process list
RESP="$(printf 'Authorization: Bearer %s\n' "$PINATA_JWT" | curl -sS --fail -X POST https://api.pinata.cloud/pinning/pinFileToIPFS \
  -H @- \
  -F "file=@$FILE" \
  -F 'pinataMetadata={"name":"ballast-logo"}' \
  -F 'pinataOptions={"cidVersion":1}')"
CID="$(printf '%s' "$RESP" | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["IpfsHash"])')"
echo "ipfs://$CID"
