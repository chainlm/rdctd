#!/usr/bin/env bash
# Renders BALLAST's contract-URI JSON from deploy/mainnet/contract-uri.template.json, pins it to the Pinata account
# that owns the site's gateway (the same flow as scripts/pin-logo.sh) and prints its ipfs:// link, the value of
# BALLAST_CONTRACT_URI. Pin the logo first: the JSON's "image" is BALLAST_LOGO.
#
#   PINATA_JWT=… BALLAST_LOGO=ipfs://… BALLAST_DESCRIPTION="…" bash scripts/pin-contract-uri.sh
#   DRY_RUN=1 BALLAST_LOGO=ipfs://… BALLAST_DESCRIPTION="" bash scripts/pin-contract-uri.sh     # prints the JSON only
#
# Every "$NAME" value of the template is replaced by that variable, which must be set: BALLAST_DESCRIPTION may be
# empty but only on purpose (BALLAST_DESCRIPTION=""), BALLAST_LOGO must be an ipfs:// link, BALLAST_EXTERNAL_LINK
# defaults to https://ballast.exchange. TEMPLATE overrides the template path. The JWT never appears in a command line.
# Progress goes to stderr; stdout is only the link.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TEMPLATE="${TEMPLATE:-$ROOT/deploy/mainnet/contract-uri.template.json}"
die() { echo "$*" >&2; exit 1; }
[[ -f "$TEMPLATE" ]] || die "template not found: $TEMPLATE"
[[ -n "${BALLAST_DESCRIPTION+set}" ]] || die "BALLAST_DESCRIPTION is not set (set it to \"\" for no description)"
[[ "${BALLAST_LOGO:-}" =~ ^ipfs://[A-Za-z0-9]+$ ]] || die "BALLAST_LOGO must be an ipfs:// link (scripts/pin-logo.sh prints one)"
export BALLAST_DESCRIPTION BALLAST_LOGO BALLAST_EXTERNAL_LINK="${BALLAST_EXTERNAL_LINK:-https://ballast.exchange}"

OUT="$(mktemp)"
trap 'rm -f "$OUT"' EXIT
python3 -I - "$TEMPLATE" "$OUT" <<'PY'
import json, os, re, sys
src, dst = sys.argv[1], sys.argv[2]
doc = json.load(open(src))
def fill(v):
    if isinstance(v, str):
        m = re.fullmatch(r"\$([A-Z_][A-Z0-9_]*)", v)
        if m:
            if m.group(1) not in os.environ:
                sys.exit(f"{m.group(1)} is not set")
            return os.environ[m.group(1)]
        return v
    if isinstance(v, dict):
        return {k: fill(x) for k, x in v.items()}
    if isinstance(v, list):
        return [fill(x) for x in v]
    return v
json.dump(fill(doc), open(dst, "w"), ensure_ascii=False, indent=2)
PY
echo "contract URI JSON:" >&2
cat "$OUT" >&2; echo >&2
if [[ "${DRY_RUN:-0}" == "1" ]]; then echo "DRY_RUN=1: not pinned" >&2; exit 0; fi

[[ -n "${PINATA_JWT:-}" ]] || die "PINATA_JWT is not set"
# the header goes in on stdin, so the JWT is not visible in the process list
RESP="$(printf 'Authorization: Bearer %s\n' "$PINATA_JWT" | curl -sS --fail -X POST https://api.pinata.cloud/pinning/pinFileToIPFS \
  -H @- \
  -F "file=@$OUT;filename=ballast-contract-uri.json;type=application/json" \
  -F 'pinataMetadata={"name":"ballast-contract-uri"}' \
  -F 'pinataOptions={"cidVersion":1}')"
CID="$(printf '%s' "$RESP" | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["IpfsHash"])')"
echo "ipfs://$CID"
