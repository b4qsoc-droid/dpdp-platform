# DPDP Platform

A multi-tenant privacy-management SaaS that helps Data Fiduciaries implement the Digital Personal
Data Protection Act, 2023 and DPDP Rules, 2025. It covers guided onboarding, notices, consent,
rights requests, data inventory and RoPA, evidence-based readiness, and governance workflows.

> **Status: foundation stage.** The shared schema, tenant isolation, local infrastructure and the
> auth/tenant-context/encryption/RBAC foundations (`packages/auth`, `packages/database`,
> `packages/crypto`) are in place and tested. There is no web UI yet and no product module is
> implemented. The platform makes no claim of statutory certification. See `docs/ARCHITECTURE.md`.

## Prerequisites (Windows)

| Tool           | Version                        |
| -------------- | ------------------------------ |
| Node.js        | 26.15.0                        |
| pnpm           | 12.29.0                        |
| Docker Desktop | Engine 29.10.1, Compose 5.8.1  |
| Git            | 2.56.1                         |
| GitHub CLI     | 2.108.0 (for repository setup) |

## First-time setup (PowerShell)

```powershell
git clone https://github.com/b4qsoc-droid/dpdp-platform.git D:\Projects\dpdp-platform
Set-Location D:\Projects\dpdp-platform
pnpm install
pnpm setup:env            # creates .env with random local secrets (never commit it)
pnpm infra:up             # starts Postgres 18, Redis 8, RustFS (S3) and Mailpit
pnpm db:deploy            # applies migrations
pnpm db:generate          # generates the Prisma client
pnpm db:verify-security   # expect: "43/43 checks passed."
```

Local services (bound to 127.0.0.1 only):

| Service            | URL / port                                                       |
| ------------------ | ---------------------------------------------------------------- |
| PostgreSQL         | `localhost:15432`                                                |
| Redis              | `localhost:16379`                                                |
| S3 API (RustFS)    | `http://localhost:19000`                                         |
| S3 console         | `http://localhost:19001`                                         |
| Mailpit (email UI) | `http://localhost:18025`                                         |
| ClamAV (optional)  | `docker compose --profile scan up -d clamav` → `localhost:13310` |

Host ports are below 20000 because Windows/Hyper-V reserves blocks of the 49152–65535 range,
and those blocks change after a reboot.

## Running the web app

`apps/web` is the Next.js app: the first screens (sign-up, email verification, sign-in, MFA, terms,
create workspace, workspace home, team, invitations, the Super Admin console) and the `/api/v1` and
`/api/auth` endpoints, served by the same Next.js process from `@dpdp/auth` (no second server).

```powershell
pnpm dev              # starts the local services, applies migrations, then the web app on http://localhost:3000
pnpm worker:start     # in a second terminal: notifications and email (see below)
```

1. Open `http://localhost:3000/sign-up`, create an account with a synthetic address (for example
   `me@example.test`) and open the verification link in Mailpit (`http://localhost:18025`).
2. Sign in. Roles that need MFA set up an authenticator (the QR code is drawn in the browser).
3. Accept the terms, create a workspace (name, slug, tick the DPA) and you land on the workspace home.
   The in-app "Your workspace is ready" notification and its email arrive once the worker runs.
4. Team page: invite someone with an email and a role; open the link from Mailpit in a private window.
5. Platform staff: there is no sign-up for staff and no API that grants the role. Sign up and verify a
   user first, then, from the repository root:

   ```powershell
   pnpm db:grant-staff me@example.test OPERATOR     # SUPER_ADMIN (default) | OPERATOR | SUPPORT
   ```

   Sign in again (staff must pass MFA) and `/admin` opens. The script uses the database owner
   connection and refuses to run with `NODE_ENV=production`.

The app is built with webpack (`next dev --webpack`, `next build --webpack`) because the workspace
packages use NodeNext `./x.js` imports that Turbopack cannot map to `.ts` files; `next.config.ts`
sets the `extensionAlias` that webpack needs. The port is 3000 (below 20000, not in a Windows
excluded range); change it in `apps/web/package.json` and `APP_BASE_URL` together, because cookies,
CSRF origin checks and email links all use `APP_BASE_URL`.

### End-to-end tests (Playwright)

```powershell
pnpm exec playwright install chromium        # once (from apps/web: pnpm --filter @dpdp/web exec playwright install chromium)
pnpm e2e                                      # builds apps/web, starts it and the worker, runs all specs
pnpm e2e:screenshots                          # re-takes docs/screenshots/*.png (synthetic data only)
```

`pnpm infra:up` must be running. The suite uses its own database `dpdp_test_e2e` (recreated each run),
Redis db 3 and port 13100, so it does not touch your development data or a running dev server. It runs
the production build (`next build` then `next start`), so the cookie and CSP checks see what ships.
Users are `@example.test` addresses and emails are read from Mailpit. The auth rate limit is relaxed for
the run (`RATE_LIMIT_AUTH_PER_MINUTE=1000`); the limits themselves are covered by the auth tests.

## Running the worker (outbox relay, notifications, reminders)

The worker is a separate Node process (`apps/worker`). It needs Redis and Postgres, plus Mailpit for
email, so run `pnpm infra:up` and `pnpm db:deploy` first. It reads the repository `.env`
(`DATABASE_URL`, `REDIS_URL`, `APP_BASE_URL`, `SMTP_*`).

```powershell
pnpm worker:start     # relay + consumers + daily reminder scheduler; Ctrl+C shuts down gracefully
```

It polls `outbox_events` (`FOR UPDATE SKIP LOCKED`), publishes each event once to BullMQ and creates
`notifications` (in-app and email). Open Mailpit at `http://localhost:18025` to see the email.
Optional tuning, all with defaults: `WORKER_CONCURRENCY`, `RELAY_BATCH_SIZE`, `RELAY_POLL_MS`,
`RELAY_MAX_ATTEMPTS` (then the event is dead-lettered), `RELAY_BASE_DELAY_MS`, `CONSUMER_ATTEMPTS`,
`DELIVERY_ATTEMPTS`, `REMINDER_CRON` (default `0 6 * * *`, UTC), `WORKER_QUEUE_PREFIX`. Logs are JSON, one
line each, and never contain email addresses. Design: `docs/events.md` §6–7.

## Compliance catalogue (no content ships with the repository)

The compliance module (assessment, controls, tasks, readiness) shows "No approved catalogue loaded yet" until
platform staff import and publish a catalogue. The content comes from the GRC owner, never from engineers.
Format and rules: `docs/CATALOGUE_FORMAT.md`. As a SUPER_ADMIN (`pnpm db:grant-staff <email> SUPER_ADMIN`, then MFA):

```
POST /api/v1/admin/catalogue/versions                  { "format": "json" | "yaml", "content": "..." }   # imports a DRAFT
POST /api/v1/admin/catalogue/versions/{id}/publish     { "confirm_grc_approval": true }                  # APPROVED, immutable
```

There is no console screen for this yet; the API is the interface.

## Everyday commands

```powershell
pnpm infra:up         # start local services
pnpm infra:down       # stop them (data kept)
pnpm infra:reset      # stop and DELETE local data volumes
pnpm --filter @dpdp/database exec prisma migrate dev --name <short_name>   # new migration (D1 review)
pnpm db:status         # migration status
pnpm lint; pnpm typecheck; pnpm test; pnpm format:check
pnpm --filter @dpdp/shared-types generate   # regenerate API types after editing docs/openapi.yaml
docker run --rm -v "${PWD}:/repo" ghcr.io/gitleaks/gitleaks:v8.30.1 git /repo   # secret scan
```

## Staging build and operations

Provider-neutral Docker images (`apps/web/Dockerfile`, `apps/worker/Dockerfile`, `packages/database/Dockerfile`
for the migration job), a staging Compose file (`infrastructure/staging/`), encrypted backup and restore
scripts (`infrastructure/backup/`) and the runbook are in place. Hosting is not decided.

```powershell
pnpm release:check          # lint, typecheck, format, tests, db:drift, db:verify-security, audit, and the 3 image builds
pnpm release:images         # only the image builds
pnpm backup:restore-drill   # restore a backup into a scratch database and run db:verify-security on the copy
bash infrastructure/staging/smoke-test.sh   # start the built images on the staging stack and check /ready (CI runs it)
pnpm db:seed-reference -- --set staging      # load plans and agreement versions from templates/reference/staging
```

Read `docs/RUNBOOK.md` (deploy, migrate, roll back, rotate secrets, back up and restore, incident first steps,
where the logs are). Copy `infrastructure/staging/.env.staging.example` for the staging variables.

CI (`.github/workflows/ci.yml`) runs on pull requests and on pushes to `develop` and `main`:
frozen-lockfile install, a dependency audit (`pnpm audit`, fails on high or critical), lint, typecheck, format check, a stale-types check, `prisma migrate
deploy` on a fresh PostgreSQL, a schema drift check (`pnpm db:drift`), `db:verify-security`, all tests (with
Postgres, Redis and Mailpit service containers), the Playwright end-to-end suite (production build of `apps/web` plus the worker) a Trivy scan of the three Docker images and the Dockerfiles (fails on high or critical findings that have a fix), and a gitleaks scan of the full history. Secrets
in CI are random per run; no repository secrets are needed.

`pnpm test` needs `pnpm infra:up` running. The database and auth suites create throwaway
databases (`dpdp_test_database`, `dpdp_test_auth`, `dpdp_test_worker`), use Redis db 1 (the worker suite uses db 2) and send synthetic emails to
Mailpit. They never touch the `dpdp` development database.

> PowerShell 5.1 prints pnpm's progress output as red `NativeCommandError` text. That is not a
> failure. To see whether a command really failed, check `$LASTEXITCODE` (0 = success).

## Documentation

- `CLAUDE.md`: rules for every developer and AI session
- `docs/ARCHITECTURE.md`: system architecture, decisions, versions
- `docs/DATABASE_SCHEMA.md`: shared schema, isolation and ledger design
- `docs/openapi.yaml`: REST contract (OpenAPI 3.1); `docs/events.md`: outbox event catalogue
- `docs/CATALOGUE_FORMAT.md`: the regulatory catalogue document format (import, publish, immutability)
- `docs/adr/`: architecture decision records
- Further documents (PRD, DFD, API contracts, developer tasks, roadmap, acceptance criteria)
  are added in later foundation steps.

## Security

Report vulnerabilities privately to the technical lead. Never use production personal data in
development, tests or AI tools. See `SECURITY.md` (added in a later foundation step).
