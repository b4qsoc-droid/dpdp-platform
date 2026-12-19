# One-shot migration job: `prisma migrate deploy` as the dpdp_migrator role, then (in the staging
# Compose file) `seed-reference.ts`, which upserts plans and agreement versions from templates/reference.
# Provider-neutral.
#
#   docker build -f packages/database/Dockerfile -t dpdp-migrate:local .   (context: the repository root)
#
# Contains the Prisma CLI, the migrations, the Prisma config and the reference data sets: no application
# code, no web or worker. It reads DATABASE_MIGRATION_URL from the environment at start (the URL of
# the migrator role) and exits 0 when the database is up to date. Never given the runtime roles'
# passwords, and the runtime images are never given this one's.
#
# Non-root (`node`, uid 1000). No secret is baked in.

ARG NODE_IMAGE=node:26.15.0-alpine3.25@sha256:df75aada7d777a1df91caffb68473c444bd6c9704280d878e6d66b4f638a58d3

FROM ${NODE_IMAGE} AS build
ENV CI=true PNPM_STORE_DIR=/pnpm-store \
    DATABASE_MIGRATION_URL=postgresql://build:build@127.0.0.1:5432/build
RUN npm install --global --ignore-scripts pnpm@12.29.0
WORKDIR /repo
COPY . .
# The database package only (its dependency tree includes the Prisma CLI, which migrate needs).
RUN --mount=type=cache,id=dpdp-pnpm-store,target=/pnpm-store \
    pnpm install --frozen-lockfile --filter "@dpdp/database" --store-dir /pnpm-store
# The reference data loader uses the generated Prisma client. (The URL above is a placeholder that
# `prisma generate` needs and never connects to; it does not reach the final stage.)
RUN pnpm --filter @dpdp/database run db:generate
# Test tooling the migration job never uses (the Prisma CLI, tsx and pg stay).
RUN cd node_modules/.pnpm \
 && rm -rf 'vitest@'* '@vitest+'* 'vite@'* 'rollup@'* '@rollup+'* 'typescript@'* '@types+'* 'rolldown@'* '@rolldown+'*

FROM ${NODE_IMAGE} AS runtime
ENV CHECKPOINT_DISABLE=1 \
    PRISMA_HIDE_UPDATE_MESSAGE=1
# busybox in the pinned base image has a HIGH CVE with a fix (CVE-2026-124747, fixed in 1.38.0-r12). Install the
# fixed revision at an exact version. Drop this when the pinned base digest already contains it.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg \
 && apk add --no-cache --upgrade openssl=3.5.10-r0 busybox=1.38.0-r13 busybox-binsh=1.38.0-r13 ssl_client=1.38.0-r13
WORKDIR /repo
COPY --from=build --chown=node:node /repo/package.json /repo/pnpm-workspace.yaml /repo/.npmrc /repo/tsconfig.base.json ./
COPY --from=build --chown=node:node /repo/node_modules ./node_modules
COPY --from=build --chown=node:node /repo/packages/database ./packages/database
# Reference data sets for `seed-reference.ts` (plans, agreement versions). Read-only content.
COPY --from=build --chown=node:node /repo/templates/reference ./templates/reference
USER node
WORKDIR /repo/packages/database
CMD ["node_modules/.bin/prisma", "migrate", "deploy"]
