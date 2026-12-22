# CLAUDE.md: repository instructions for every developer and AI session

Build an original DPDP privacy-management SaaS to the approved specification
(`docs/PRD.md`, derived from the DPDP Phase 1 Development Blueprint v1.0, 17 Dec 2026).
Digital Anumati is the functional benchmark only. Do not copy its content, text or design.

## Non-negotiable rules

1. **Never fabricate.** No dummy metrics, placeholder compliance results, fake tests, invented
   statutory requirements or "coming soon" features presented as working. If something is manual
   or limited, say so in the UI and in the PR.
2. **Never put real personal data, client evidence or production secrets** into code, fixtures,
   logs, prompts or AI chats. Use synthetic data (reserved domains such as `@example.invalid` /
   `@example.test`, generated ids).
3. **Inspect before editing.** Read the relevant files, `docs/ARCHITECTURE.md` and
   `docs/DATABASE_SCHEMA.md` first.
4. **Work only on your assigned modules** (`docs/DEVELOPER_n_TASKS.md`). Schema changes go
   through a PR that D1 reviews.
5. **Tenant isolation is enforced in three layers. Never weaken any of them:**
   - server-side authorisation on every route, object and job (membership + role + scope);
   - every tenant query runs inside a transaction with `app.tenant_id` set (row-level security);
   - composite `(tenant_id, x_id)` foreign keys;
   - never take `tenant_id` from the request body, path or query string. Derive it from the
     session membership, API key or site key on the server.
6. **No homemade crypto or auth.** Use Better Auth for identity and MFA, Node `crypto`
   (AES-256-GCM, HMAC-SHA-256) via the shared helpers, and signed short-lived S3 URLs.
7. **Never disable tests, RLS, triggers or CI checks** to make something pass.
8. The legal owner validates the legal text. Engineers implement the catalogue the GRC owner
   approves and must not reword statutory obligations.

## Stack (exact versions in `docs/ARCHITECTURE.md` §6)

Next.js App Router · TypeScript · React · Tailwind CSS · shadcn/ui · PostgreSQL 18 · Prisma 7 ·
Redis + BullMQ · S3-compatible storage · Better Auth (MFA) · Zod · REST + OpenAPI 3.1 ·
Vitest · Playwright · Docker Compose · GitHub Actions · pnpm workspaces.

## Repository map

| Path                    | Purpose                                                          | Owner     |
| ----------------------- | ---------------------------------------------------------------- | --------- |
| `apps/web`              | Next.js: tenant workspace, Super Admin, privacy centre, REST API | shared    |
| `apps/worker`           | BullMQ workers: outbox, notifications, webhooks, retention       | D1        |
| `packages/database`     | Prisma schema, migrations, RLS, `withTenant` & audit writers     | D1        |
| `packages/auth`         | Better Auth, sessions, MFA, tenant resolution, RBAC, routes      | D1        |
| `packages/storage`      | Object storage port (S3 + in-memory fake), signed URLs           | D1        |
| `packages/crypto`       | Envelope encryption, lookup HMACs, API key format                | D1        |
| `packages/logging`      | Structured JSON logs, `request_id`, redaction of secrets and PII | D1        |
| `packages/shared-types` | Types generated from `docs/openapi.yaml`, events, pagination     | D1        |
| `packages/ui`           | Design system (shadcn/ui based)                                  | D1        |
| `packages/consent`      | Purposes, notices, consent ledger, processing validation         | D2        |
| `packages/privacy`      | Privacy centre, rights requests, grievances, nominations         | D2        |
| `packages/webhooks`     | Signed webhooks: endpoint API, SSRF guard, signing (M32)         | D2        |
| `packages/web-sdk`      | Versioned browser SDK                                            | D2        |
| `packages/governance`   | Inventory, RoPA, retention, erasure, vendors, risk, breach       | D3        |
| `packages/compliance`   | Catalogue, assessments, controls, evidence, readiness, reports   | D1 / D3   |
| `packages/integrations` | Connector framework (P2 connectors feature-flagged)              | D1        |
| `templates/`            | GRC-approved template content                                    | GRC owner |
| `infrastructure/`       | Docker, staging compose, backup/restore scripts                  | D1        |
| `docs/`                 | Specification, architecture, contracts, tasks                    | all       |

## Workflow per task

Read spec → plan → implement DB/API/UI → test the happy path **and** denied access →
`pnpm lint && pnpm typecheck && pnpm test && pnpm db:drift && pnpm db:verify-security` → review your own diff →
update docs → open a PR to `develop` with acceptance evidence and known limitations.

## Prompt pattern for AI-assisted work

"Implement [module ID] only. Read CLAUDE.md, docs/ARCHITECTURE.md, docs/DATABASE_SCHEMA.md and
docs/openapi.yaml and docs/events.md. Deliver working database, API and UI with tenant isolation, state
transitions, audit events, tests and docs. List files changed, test results, limitations and
dependencies. Do not claim completion until acceptance tests pass."

## Commands (PowerShell, repo root)

```powershell
pnpm install                 # dependencies (pinned, exact)
pnpm setup:env               # first time only: creates .env with random local secrets
pnpm infra:up                # Postgres, Redis, object storage, Mailpit
pnpm db:deploy               # apply migrations
pnpm db:generate             # generate Prisma client
pnpm db:verify-security      # RLS / ledger / privilege verification (must be 100% PASS)
pnpm db:seed-reference -- --set staging   # upsert plans + agreement versions from templates/reference/<set> (production-safe)
pnpm db:drift                # migrations vs prisma/schema: must print "No difference detected" (CI runs it)
pnpm lint; pnpm typecheck; pnpm test
pnpm release:check          # before cutting a staging build: all gates + dependency audit + builds the 3 images
pnpm backup:restore-drill    # back up, restore into a scratch DB, run db:verify-security on the copy (docs/RUNBOOK.md)
pnpm --filter @dpdp/shared-types generate   # after editing docs/openapi.yaml (CI checks it)
```

## Logging and operations

- Log with `@dpdp/logging` (`logger.info('event', { request_id, ... })`): one JSON line on stdout. Fields are redacted by
  key name and value shape, and error messages are never logged (use `logger.failure`). Log ids, codes and counts only.
- `GET /api/health` (liveness, no dependencies) and `GET /api/ready` (database, Redis, object store). Deploy, rollback,
  secrets rotation, backup/restore and incident steps are in `docs/RUNBOOK.md`.

## API and session rules

- Change `docs/openapi.yaml` first, regenerate types, then implement. JSON keys are snake_case.
  Errors use `{ error: { code, message, request_id } }`. Lists use cursor pagination
  (`parsePage`/`toPage`). New outbox events go in `docs/events.md` and the spec's `webhooks`.
- MFA is required for CLIENT_ADMIN, PRIVACY_OFFICER, CONSULTANT, AUDITOR and platform staff;
  optional for DEPARTMENT_OWNER (ADR 0001, approved 17 Dec 2026).
- Sessions: 8 h absolute (Better Auth `expiresIn`, no refresh) and 30 min idle
  (`session-policy.ts`). Do not enable Better Auth's cookie cache or session refresh.

## Data access and authorisation in code

- Use `withTenant(ctx.db, db => …)` from `@dpdp/database`. Workers use
  `withTenantJob(job.data, (db, ctx) => …)` with a payload built by `tenantJobPayload(ctx)`.
  There is no exported `PrismaClient`; `@dpdp/database/internal`, generated Prisma code, `pg`
  and `@prisma/*` are blocked by ESLint outside `packages/database` and `packages/auth`.
- Declare every route with `defineRoute({ auth, permission, … })`. Tenant, API-key and site-key
  routes must name a permission; object-level checks call `can(ctx, action, resource)`.
  Deny by default. Return 404 for objects in another tenant.
- Audit with `writeAuditEvent(db, ctx.db, { action, targetType, targetId, metadata })`.
  Metadata holds ids, enum values and counts only: audit rows are hash-chained and cannot be
  erased.
- Encrypt personal-data columns with `EnvelopeCipher` (`@dpdp/crypto`), with a context string
  of `<tenantId>:<table>.<column>`. Use `LookupHasher` for searchable hashes.

## Database rules (details in docs/DATABASE_SCHEMA.md)

- New tenant table: `tenantId` + `tenant` relation + `@@unique([tenantId, id])`, composite FKs.
  The migration must end with `SELECT app_apply_tenant_rls();`.
- Never edit an applied migration. Create a new one.
- Raw SQL inserts must supply `id` and `updated_at` (Prisma generates them client-side).
- `seq`, `prev_hash`, `hash` on ledgers are set by triggers. Never set them in code.
