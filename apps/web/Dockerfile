# DPDP Platform web app (Next.js standalone output). Provider-neutral.
#
#   docker build -f apps/web/Dockerfile -t dpdp-web:local .        (context: the repository root)
#
# - Multi-stage: the build stage has the full toolchain; the final image has only the traced server,
#   the static assets and Node. No package manager, no dev dependencies, no source, no .env.
# - Pinned: Node image by tag AND digest, pnpm by exact version, dependencies by the frozen lockfile.
# - Non-root: runs as the unprivileged `node` user (uid 1000). No secret is baked in: every setting is
#   read from the environment at start (see .env.staging.example). The one build-time variable below
#   is a syntactically valid placeholder that `prisma generate` needs and never connects to.

ARG NODE_IMAGE=node:26.15.0-alpine3.25@sha256:df75aada7d777a1df91caffb68473c444bd6c9704280d878e6d66b4f638a58d3

FROM ${NODE_IMAGE} AS build
ENV CI=true \
    NEXT_TELEMETRY_DISABLED=1 \
    NEXT_OUTPUT=standalone \
    PNPM_STORE_DIR=/pnpm-store \
    DATABASE_MIGRATION_URL=postgresql://build:build@127.0.0.1:5432/build
RUN npm install --global --ignore-scripts pnpm@12.29.0
WORKDIR /repo
COPY . .
RUN --mount=type=cache,id=dpdp-pnpm-store,target=/pnpm-store \
    pnpm install --frozen-lockfile --store-dir /pnpm-store
RUN pnpm db:generate
RUN pnpm --filter @dpdp/web build

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000
# The runtime needs Node only: remove the package managers (smaller image, fewer scanner findings).
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg
# busybox in the pinned base image has a HIGH CVE with a fix (CVE-2026-124747, fixed in 1.38.0-r12). Install the
# fixed revision at an exact version. Drop this when the pinned base digest already contains it.
RUN apk add --no-cache --upgrade busybox=1.38.0-r13 busybox-binsh=1.38.0-r13 ssl_client=1.38.0-r13
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "apps/web/server.js"]
