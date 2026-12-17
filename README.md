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
pnpm db:verify-security   # expect: "37/37 checks passed."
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

CI (`.github/workflows/ci.yml`) runs on pull requests and on pushes to `develop` and `main`:
frozen-lockfile install, lint, typecheck, format check, a stale-types check, `prisma migrate
deploy` on a fresh PostgreSQL, a schema drift check, `db:verify-security`, all tests (with
Postgres, Redis and Mailpit service containers) and a gitleaks scan of the full history. Secrets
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
- `docs/adr/`: architecture decision records
- Further documents (PRD, DFD, API contracts, developer tasks, roadmap, acceptance criteria)
  are added in later foundation steps.

## Security

Report vulnerabilities privately to the technical lead. Never use production personal data in
development, tests or AI tools. See `SECURITY.md` (added in a later foundation step).
