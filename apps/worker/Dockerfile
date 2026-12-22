# DPDP Platform worker (BullMQ: outbox relay, notifications, reminders, reports, malware scan).
# Provider-neutral.
#
#   docker build -f apps/worker/Dockerfile -t dpdp-worker:local .   (context: the repository root)
#
# The workspace packages ship TypeScript source, so the worker runs it through `tsx` (a production
# dependency of the worker). Only production dependencies of the worker and the workspace packages it
# uses are installed; the Prisma client is generated in the build stage and copied across.
#
# PDF reports need a Chromium. It is installed from the Alpine repository at an exact version.
# Build with `--build-arg WITH_CHROMIUM=false` for a smaller image that cannot render PDFs (CSV
# reports still work); readiness PDFs then fail with `pdf_renderer_unavailable`.
#
# Non-root (`node`, uid 1000). No secret is baked in; settings come from the environment.

ARG NODE_IMAGE=node:26.15.0-alpine3.25@sha256:df75aada7d777a1df91caffb68473c444bd6c9704280d878e6d66b4f638a58d3

FROM ${NODE_IMAGE} AS build
ENV CI=true \
    PNPM_STORE_DIR=/pnpm-store \
    DATABASE_MIGRATION_URL=postgresql://build:build@127.0.0.1:5432/build
RUN npm install --global --ignore-scripts pnpm@12.29.0
WORKDIR /repo
COPY . .
RUN --mount=type=cache,id=dpdp-pnpm-store,target=/pnpm-store \
    pnpm install --frozen-lockfile --store-dir /pnpm-store
RUN pnpm db:generate
# Production dependencies only, for the worker and the workspace packages it depends on.
RUN --mount=type=cache,id=dpdp-pnpm-store,target=/pnpm-store \
    rm -rf node_modules apps/*/node_modules packages/*/node_modules \
 && pnpm install --frozen-lockfile --prod --filter "@dpdp/worker..." --store-dir /pnpm-store
# The worker imports @dpdp/auth (for the SMTP mailer), whose dependency tree also pulls in packages the
# worker never loads: Next.js and its compiler, the Prisma CLI and its studio/dev tooling, sharp, React and
# the type packages (about 600 MB). Remove them from the image. Dangling links are harmless: nothing
# imports them. CI proves it on every change: infrastructure/staging/smoke-test.sh starts this image and
# checks /ready (the worker loads every module it uses at start) and renders a PDF.
RUN cd node_modules/.pnpm \
 && rm -rf 'next@'* '@next+'* '@img+'* '@playwright+'* 'playwright@'* 'prisma@'* '@prisma+studio-core'* \
           '@prisma+dev@'* '@prisma+engines@'* '@electric-sql+'* 'effect@'* 'elkjs@'* 'caniuse-lite@'* \
           'react-dom@'* 'react@'* 'scheduler@'* 'typescript@'* '@types+'* 'fast-check@'* 'remeda@'* 'lodash@'*

FROM ${NODE_IMAGE} AS runtime
ARG WITH_CHROMIUM=true
ENV NODE_ENV=production \
    PDF_CHROMIUM_PATH=/usr/bin/chromium-browser
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg
# busybox in the pinned base image has a HIGH CVE with a fix (CVE-2026-124747, fixed in 1.38.0-r12). Install the
# fixed revision at an exact version. Drop this when the pinned base digest already contains it.
# Exact versions (Alpine 3.25). If a build fails with "no such package", Alpine has dropped that
# revision: bump the pin deliberately and re-test the PDF reports.
RUN apk add --no-cache --upgrade busybox=1.38.0-r13 busybox-binsh=1.38.0-r13 ssl_client=1.38.0-r13 \
 && if [ "$WITH_CHROMIUM" = "true" ]; then \
      apk add --no-cache chromium=159.0.8154.58-r0 font-liberation=2.1.5-r2 ; \
    fi
WORKDIR /app
COPY --from=build --chown=node:node /repo/package.json /repo/pnpm-workspace.yaml /repo/.npmrc /repo/tsconfig.base.json ./
COPY --from=build --chown=node:node /repo/node_modules ./node_modules
COPY --from=build --chown=node:node /repo/apps/worker ./apps/worker
COPY --from=build --chown=node:node /repo/packages/auth ./packages/auth
COPY --from=build --chown=node:node /repo/packages/compliance ./packages/compliance
COPY --from=build --chown=node:node /repo/packages/crypto ./packages/crypto
COPY --from=build --chown=node:node /repo/packages/database ./packages/database
COPY --from=build --chown=node:node /repo/packages/governance ./packages/governance
COPY --from=build --chown=node:node /repo/packages/i18n ./packages/i18n
COPY --from=build --chown=node:node /repo/packages/logging ./packages/logging
COPY --from=build --chown=node:node /repo/packages/shared-types ./packages/shared-types
COPY --from=build --chown=node:node /repo/packages/storage ./packages/storage
COPY --from=build --chown=node:node /repo/packages/webhooks ./packages/webhooks
USER node
WORKDIR /app/apps/worker
ENV WORKER_HEALTH_PORT=8081
EXPOSE 8081
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8081/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "node_modules/tsx/dist/cli.mjs", "src/main.ts"]
