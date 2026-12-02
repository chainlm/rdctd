# Ballast price-updater keeper. Build context: the repo root (pnpm workspace). Built and pushed by
# .github/workflows/images.yml; the server only pulls it (deploy/coolify/docker-compose.yml, mem_limit 96m). No build
# step: Node runs the TypeScript sources with --experimental-strip-types, like xbot. No public port: /health listens
# on 127.0.0.1 inside the container, for the healthcheck below only.
FROM node:22-slim
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches patches
COPY packages/sdk/package.json packages/sdk/
COPY apps/keeper/package.json apps/keeper/
# all dependencies (not --prod): the SDK resolves viem through its own devDependency link
RUN CI=true pnpm install --frozen-lockfile --filter "@ballast/keeper..."
COPY packages/sdk packages/sdk
COPY apps/keeper apps/keeper
WORKDIR /app/apps/keeper
ENV NODE_ENV=production
ENV PORT=8080
# Run as the unprivileged "node" user that ships with the image (it owns nothing it could rewrite).
USER node
# /health: 200 while cycles complete (or the keeper is disabled), 503 after three intervals without one
HEALTHCHECK --interval=60s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Node directly, not pnpm (corepack would download pnpm on every start). For the 96 MB container: a 64 MB old space,
# and 1 MB semi-spaces (the default 16 MB young generation is sized for throughput, not for one cycle per 5 min).
CMD ["node", "--experimental-strip-types", "--disable-warning=ExperimentalWarning", "--max-old-space-size=64", \
  "--max-semi-space-size=1", "src/main.ts"]
