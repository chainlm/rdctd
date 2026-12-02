#!/usr/bin/env bash
# Prints the indexing id: a hash of everything that decides what the indexer writes into its database, and nothing
# else. The indexer names its schema after it (ballast_<slot>_<first 12>, scripts/indexer-entry.mjs), so:
#   - a change that cannot alter the index or how a slot runs (the REST API in apps/indexer/src/api, tests, READMEs,
#     the web app, the bot, ...) keeps the id: the live slot is not touched at all (deploy/coolify/rollout.sh), only
#     the api container takes the new image;
#   - a change that can (handlers, schema, config, the SDK code they import, contract addresses and start blocks, the
#     ponder patch, the resolved versions of the indexer's and the SDK's dependencies, and the slot's runtime: the
#     Dockerfile and the container entry script) gives a new id: a new slot indexes into a new schema while the live
#     one keeps serving (deploy/coolify/README.md).
# It must cover at least what Ponder hashes into its own build id (ponder.config.ts's contracts, ponder.schema.ts and
# every file under src/ except src/api/** and *.test.* / *.spec.*): two builds with one schema name and different
# Ponder build ids would stop with a MigrationError. It covers more on purpose: the SDK, the deployments and the
# patch change what the handlers do without changing Ponder's build id.
#
# From the git index (the blob ids of the tracked files), so the same sources give the same id on any commit and any
# machine; in CI the checkout is clean, locally uncommitted edits count once they are staged. The lockfile counts only
# through the two importer blocks (apps/indexer, packages/sdk): their resolved versions carry ponder's version and
# patch hash; a dependency bump in another app does not re-index.
#
#   bash scripts/indexing-id.sh          the full id (40 hex)
#   bash scripts/indexing-id.sh --list   the inputs, for a look at what counts
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

inputs() {
  git ls-files -s -- \
    apps/indexer/ponder.config.ts \
    apps/indexer/ponder.schema.ts \
    apps/indexer/Dockerfile \
    scripts/indexer-entry.mjs \
    apps/indexer/src \
    packages/sdk/src \
    packages/sdk/package.json \
    contracts/deployments \
    patches \
    | grep -Ev $'\tapps/indexer/src/api/' \
    | grep -Ev '\.(test|spec)\.(js|mjs|cjs|ts|mts|cts|tsx)$' \
    || true
  # the importer blocks of the lockfile ("  apps/indexer:" and "  packages/sdk:" up to the next importer)
  awk '
    /^[^ ]/ { section = $0 }
    section == "importers:" && /^  [^ ]/ { importer = $1 }
    section == "importers:" && (importer == "apps/indexer:" || importer == "packages/sdk:")
  ' pnpm-lock.yaml
}

if [ "${1:-}" = "--list" ]; then
  inputs
else
  inputs | git hash-object --stdin
fi
