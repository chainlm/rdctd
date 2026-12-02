# Rdctd monitor: owner-level chain events and liveness checks, alerting to a webhook. Read-only, holds no key.
# Build context: the repo root (pnpm workspace).
FROM node:22-slim
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches patches
COPY packages/sdk/package.json packages/sdk/
COPY apps/monitor/package.json apps/monitor/
RUN CI=true pnpm install --frozen-lockfile --filter "@rdctd/monitor..."
COPY packages/sdk packages/sdk
COPY apps/monitor apps/monitor
WORKDIR /app/apps/monitor
ENV NODE_ENV=production
USER node
CMD ["node", "--experimental-strip-types", "--disable-warning=ExperimentalWarning", "src/main.ts"]
