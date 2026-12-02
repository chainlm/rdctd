#!/usr/bin/env bash
# Pins an image to the Pinata account that owns the site's gateway and prints its ipfs:// link (the value of
# GENESIS_LOGO for the deploy). The dedicated gateway only serves content pinned in its own account.
#
#   PINATA_JWT=… bash scripts/pin-logo.sh path/to/logo.png
set -euo pipefail
FILE="${1:-}"
[[ -n "$FILE" ]] || { echo "usage: pin-logo.sh <image file>" >&2; exit 1; }
[[ -n "${PINATA_JWT:-}" ]] || { echo "PINATA_JWT is not set" >&2; exit 1; }
[[ -f "$FILE" ]] || { echo "logo file not found: $FILE" >&2; exit 1; }
# the header goes in on stdin, so the JWT is not visible in the process list
RESP="$(printf 'Authorization: Bearer %s\n' "$PINATA_JWT" | curl -sS --fail -X POST https://api.pinata.cloud/pinning/pinFileToIPFS \
  -H @- \
  -F "file=@$FILE" \
  --form-string 'pinataMetadata={"name":"rdctd-logo"}' \
  --form-string 'pinataOptions={"cidVersion":1}')"
CID="$(printf '%s' "$RESP" | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["IpfsHash"])')"
echo "ipfs://$CID"
