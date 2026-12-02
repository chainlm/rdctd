# Ballast launchpad indexer (GIWA). Build context: the repo root (pnpm workspace). Built and pushed by
# .github/workflows/images.yml; the server only pulls it (deploy/coolify/docker-compose.yml).
#
# One image, two roles (ROLE): `indexer` (default) is one blue/green indexer slot (`ponder start`), `api` is the
# public REST API (`ponder serve` on the views schema ballast_live). scripts/indexer-entry.mjs prepares the database
# for the role and prints the ponder arguments; the shell then execs ponder, so ponder gets the container's signals.
FROM node:22-slim
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches patches
COPY packages/sdk/package.json packages/sdk/
COPY apps/indexer/package.json apps/indexer/
COPY apps/web/package.json apps/web/
COPY contracts/package.json contracts/
RUN pnpm install --frozen-lockfile --filter "@ballast/indexer..."
COPY packages/sdk packages/sdk
COPY apps/indexer apps/indexer
COPY scripts/indexer-entry.mjs apps/indexer/entry.mjs
WORKDIR /app/apps/indexer
ENV NODE_ENV=production
# BUILD_ID is the git commit the image was built from, SOURCE_ID the hash of the sources the image was built from
# (/lag → build, source; the deploy workflow waits for the API's source). INDEXING_ID is the hash of what shapes the
# index (scripts/indexing-id.sh): an indexer slot names its schema ballast_<slot>_<first 12 of it>, so an image whose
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
