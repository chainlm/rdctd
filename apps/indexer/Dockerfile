# Rdctd indexer (Ponder) and its read-only REST API. Build context: the repo root (pnpm workspace).
# One image, two roles (scripts/indexer-entry.mjs): ROLE=indexer follows the chain into its own schema, ROLE=api
# serves the public API from the views schema the caught-up indexer points at its tables.
# INDEXING_ID names the indexer's schema: pass `--build-arg INDEXING_ID=$(bash scripts/indexing-id.sh)` so a change
# to what shapes the index gets a fresh schema (and the old one keeps serving until the new one has caught up).
FROM node:22-slim
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches patches
COPY packages/sdk/package.json packages/sdk/
COPY apps/indexer/package.json apps/indexer/
COPY apps/web/package.json apps/web/
COPY contracts/package.json contracts/
RUN CI=true pnpm install --frozen-lockfile --filter "@rdctd/indexer..."
COPY packages/sdk packages/sdk
COPY apps/indexer apps/indexer
COPY scripts/indexer-entry.mjs apps/indexer/entry.mjs
# The image's own indexing id, for a build that is given none (INDEXING_ID stays "local": a server that builds from the
# repository cannot run scripts/indexing-id.sh, which reads git). A hash of what shapes the index: the handlers, schema
# and config (not the REST API or the tests), the SDK, the entry script, the patches and the lockfile. Same sources,
# same id, so a rebuild resumes its schema and only an indexing change re-indexes.
RUN { find apps/indexer/ponder.config.ts apps/indexer/ponder.schema.ts apps/indexer/entry.mjs apps/indexer/src packages/sdk/src \
        packages/sdk/package.json patches pnpm-lock.yaml -type f ! -path 'apps/indexer/src/api/*' ! -name '*.test.*' ! -name '*.spec.*' \
      | LC_ALL=C sort | xargs sha1sum; } | sha1sum | cut -c1-40 > apps/indexer/.indexing-id
WORKDIR /app/apps/indexer
ENV NODE_ENV=production
# BUILD_ID is the git commit the image was built from, SOURCE_ID the hash of the sources the image was built from
# (/lag → build, source; the deploy workflow waits for the API's source). INDEXING_ID is the hash of what shapes the
# index (scripts/indexing-id.sh): an indexer slot names its schema rdctd_<slot>_<first 12 of it>, so an image whose
# change cannot alter the index (the REST API, docs, other apps) resumes its slot's schema in seconds, and only a real
# indexing change indexes into a new schema, in the other slot, while the live one keeps serving.
ARG BUILD_ID=local
ARG SOURCE_ID=local
ARG INDEXING_ID=local
ENV BUILD_ID=$BUILD_ID
ENV SOURCE_ID=$SOURCE_ID
ENV INDEXING_ID=$INDEXING_ID
ENV ROLE=indexer
# Run as the unprivileged "node" user that ships with the image.
RUN chown -R node:node /app/apps/indexer
USER node
# No `ponder db prune` here any more: it drops every schema without a fresh heartbeat, including the one a restarted
# container is about to resume (Ponder does not always unlock on shutdown). The slot prunes old index schemas itself,
# keeping the live one and the previous one (scripts/indexer-entry.mjs). An idle slot (INDEXER_ON=0) only waits for
# its stop signal; /tmp/idle tells its healthcheck. Ponder is started from its own bin: pnpm is not needed at runtime.
CMD ["sh", "-c", "args=$(node entry.mjs) || exit 1; if [ \"$args\" = idle ]; then touch /tmp/idle; trap 'exit 0' TERM INT; while :; do sleep 3600 & wait $!; done; fi; exec ./node_modules/.bin/ponder $args"]
