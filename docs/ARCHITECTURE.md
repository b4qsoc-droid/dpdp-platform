# Architecture: DPDP Platform, Phase 1

| Field  | Value                                                                                                |
| ------ | ---------------------------------------------------------------------------------------------------- |
| Source | DPDP Phase 1 Development Blueprint v1.0 (17 Dec 2026), internal engineering handover                 |
| Status | Foundation baseline. Schema and isolation are implemented and verified. Modules not started.         |
| Owner  | Developer 1 (architecture, schema, CI, release)                                                      |
| Freeze | Architecture, shared schema, auth and tenant boundaries freeze **18 Dec 2026** (blueprint milestone) |

---

## 1. Blueprint analysis (Step 1)

### 1.1 What Phase 1 must deliver

A controlled initial client can **register, create a tenant, publish a notice, embed an SDK,
capture and withdraw consent, handle verified rights requests, map data and produce an
evidence-backed readiness report**. Each statutory obligation has either a workflow or a
documented manual action. There is no claim of statutory certification.

| Tier                            | Scope                                                                                                                                                                                                                                                                       |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **P0 (launch gate)**            | Tenant security, onboarding, consent + notices, web SDK, privacy centre, rights requests, inventory/RoPA, applicable assessment, evidence, essential governance (M01–M11, M14–M17, M20, M27, M29, M32–M34, M36–M38, M40)                                                    |
| **P1 (limited)**                | Manual/generic workflows: classification, data mapping, retention, erasure, vendors, risk/DPIA, breach, documents, audit, languages, consultant workspace (M19, M21–M26, M28, M30, M35, M39). A P1 item that a specific client needs becomes a launch gate for that client. |
| **P2 (later, feature-flagged)** | Cookie/website scanners, data discovery, guardian consent, M365/GitHub/Jira connectors, mobile SDKs, OCR, paid billing (M12, M13, M18, M31)                                                                                                                                 |

**Launch exclusions:** no Consent Manager registration (Rule 4 applies to registered Consent
Managers, not a client CMP), no automatic Data Protection Board filings, no production use for
special cases (children/guardians, SDF) until safeguards are verified, and no enterprise parity
on 26 Dec.

### 1.2 Constraints and capacity

- 240 hours total (3 developers × 10 days × 8 h) to 26 Dec, including 48 h QA/release buffer. There
  is a possible extra 120 h on 27–31 Dec only if everyone works every day. **Today is 17 Dec. The
  schema/contract day is today.**
- If capacity drops: cut P2, simplify P1 to assisted workflows, and protect the P0 gates.
- Legal baseline: Act 2023, Rules 2025 and corrigenda, the commencement notification and the
  2026 order. The blueprint says the main substantive duties are scheduled for **13 May 2027**,
  so client onboarding on 1 Jan 2027 is readiness work ahead of commencement. The legal owner
  must confirm the current consolidated text before client use.

### 1.3 External dependencies that block engineering

| Date due  | From                | Item                                                                                           | Blocks                 |
| --------- | ------------------- | ---------------------------------------------------------------------------------------------- | ---------------------- |
| 18 Dec    | GRC / product owner | Approved obligation catalogue seeds, conditional applicability rules, onboarding questionnaire | M27, M36, M37, M40     |
| 19 Dec    | GRC                 | Notice text, consent purposes, inventory/RoPA fields, role permissions                         | M08–M10, M17, M20, M05 |
| 20–21 Dec | GRC                 | Rights, retention, incident, vendor, risk templates; Rule 6 evidence tests                     | M15–M16, M22–M26, M36  |
| 22–23 Dec | GRC                 | Synthetic client records, report format, sign-off criteria                                     | M34, T12               |
| 18 Dec    | Product owner       | Confirm authentication approach (decision D-04). **Approved 17 Dec 2026.**                     | M04                    |

Engineering will not write statutory content to fill gaps. Until the approved catalogue arrives,
the catalogue tables stay empty and the readiness engine reports "no approved catalogue".

### 1.4 Discrepancies resolved

| Topic          | Blueprint                                                         | Instruction                                                                             | Resolution                                                                           |
| -------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Branch names   | `feature/saas-core`, `feature/consent-sdk`, `feature/privacy-ops` | `feature/dev1-saas-grc`, `feature/dev2-consent-privacy`, `feature/dev3-data-governance` | Use the instruction's names. Same ownership split.                                   |
| AI tooling     | Claude Code                                                       | Claude Chat                                                                             | Both are supported. CLAUDE.md works for either. AI output always needs human review. |
| "Managed auth" | Managed login/reset, admin MFA                                    | Secure authentication + MFA                                                             | Better Auth (see D-04). Approved by the product owner, 17 Dec 2026.                  |
| Docs location  | `docs/dfd.md`, `architecture.md`                                  | Upper-case names                                                                        | Upper-case names under `docs/`. `CLAUDE.md` and `README.md` at the root.             |

---

## 2. System context

```mermaid
flowchart LR
  subgraph Public["Public zone"]
    DP["Data Principal<br/>(browser)"]
    SDK["Web SDK on client site<br/>(public site key)"]
  end
  subgraph ClientSys["Client systems"]
    BE["Client backend<br/>(server API key)"]
    WH["Client webhook receiver"]
  end
  subgraph Platform["DPDP Platform (India region)"]
    WEB["apps/web (Next.js)<br/>workspace · /admin · /p/:slug · /api/v1"]
    WRK["apps/worker (BullMQ)"]
    PG[("PostgreSQL 18<br/>RLS")]
    RD[("Redis 8")]
    S3[("Private S3<br/>evidence / quarantine / reports")]
    MAIL["Email provider"]
  end
  STAFF["Client staff<br/>admin / privacy officer /<br/>dept owner / auditor"]
  OPS["Platform operator<br/>(Super Admin)"]

  DP --> SDK --> WEB
  DP -->|privacy centre| WEB
  BE -->|processing/validate, consent| WEB
  STAFF --> WEB
  OPS -->|/admin, platform role| WEB
  WEB --> PG
  WEB --> RD
  WEB -->|signed URLs| S3
  WRK --> PG
  WRK --> RD
  WRK --> S3
  WRK --> MAIL
  WRK -->|signed webhooks| WH
```

**Trust boundaries:** (1) the public browser and SDK, (2) the authenticated tenant workspace,
(3) the privileged operator, (4) job workers, (5) external connectors.
Public site keys are separate from server credentials. Operational logs carry no raw personal data.

**Processor/fiduciary roles:** clients stay accountable as Data Fiduciaries. The platform is
generally a processor for customer-controlled operations, and a fiduciary for its own business
processing (accounts, billing, support). The roles for each activity are defined in the DPA and
the platform notices.

---

## 3. Monorepo layout

```
dpdp-platform/
├─ apps/
│  ├─ web/                 Next.js App Router: (auth), (onboarding), (app) workspace, admin, /api/v1, /api/auth  [first slice created]
│  └─ worker/              BullMQ workers + schedulers
├─ packages/
│  ├─ database/            Prisma schema (multi-file), migrations, RLS, withTenant & audit writers  [created]
│  ├─ auth/                Better Auth, sessions + MFA, tenant/API-key/site-key resolution, RBAC, route layer  [created]
│  ├─ crypto/              Envelope encryption (KMS interface), lookup HMACs, API key format  [created]
│  ├─ logging/             Structured JSON logs, request_id, redaction of secrets and personal data  [created]
│  ├─ shared-types/        Types generated from docs/openapi.yaml, error envelope, pagination, event catalogue  [created]
│  ├─ ui/                  Design system on shadcn/ui + Tailwind (@dpdp/ui)  [created]
│  ├─ i18n/                Language list (Eighth Schedule, platform approval), catalogues/translator, locale negotiation, notice-locale helpers (M35)  [created]
│  ├─ consent/             Purposes, notices, consent ledger, processing decisions (D2)
│  ├─ privacy/             Privacy centre, rights, grievances, nominations (D2)
│  ├─ web-sdk/             Browser SDK (versioned, framework-free) (D2)
│  ├─ governance/          Inventory, RoPA, retention, erasure, vendors, risk, breach (D3)
│  ├─ compliance/          Catalogue import, assessments, controls, tasks, readiness, reports, documents (M27, M28, M34, M36, M37, M40)  [created]; evidence later (D3)
│  └─ integrations/        Connector framework, webhook signing, credential vault access (D1)
├─ templates/              GRC-approved template content (25 essential templates)
├─ tests/                  e2e (Playwright), cross-package integration, security smoke
├─ infrastructure/         docker/, deployment, backup/restore runbooks
├─ scripts/                Developer tooling (setup-env.ps1)
└─ docs/
```

Packages are created only when their step starts, so no empty package pretends to be done.
Domain packages hold services (business rules and state machines) and never import from `apps/`.
`apps/web` route handlers stay thin: they validate input, authenticate, call a service and map the
response.

---

## 4. Key decisions

| ID   | Decision                                                                                                                                                                             | Rationale                                                                                                                                                                                                                                                                                                    |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D-01 | pnpm workspaces, no Turborepo                                                                                                                                                        | Fewer tools in a 10-day window. `pnpm -r` is enough for 3 apps/packages per developer.                                                                                                                                                                                                                       |
| D-02 | One Next.js app hosts workspace, Super Admin (`/admin`), privacy centre (`/p/[slug]`) and REST API (`/api/v1`). A separate worker app.                                               | One deployable for 3 developers. Route groups keep surfaces apart. Workers scale independently.                                                                                                                                                                                                              |
| D-03 | Shared-schema multi-tenancy. `tenant_id` on every tenant table, composite FKs, PostgreSQL RLS, four DB roles.                                                                        | The blueprint's database guardrails. Isolation holds even if application code has a bug. Verified by `pnpm db:verify-security`.                                                                                                                                                                              |
| D-04 | **Authentication: Better Auth 1.7.30** (email + password with verification, reset, TOTP MFA, session revocation). It runs in-process and stores data in our India-region PostgreSQL. | Proven library, not a homemade password flow. Keeps identity data in-region. Recorded in `docs/adr/0001-auth-better-auth.md`. **Approved by the product owner, 17 Dec 2026.** MFA is required for client admins, privacy officers, consultants, auditors and platform staff; optional for department owners. |
| D-05 | Prisma 7.10.1 with `@prisma/adapter-pg`, multi-file schema (one file per domain)                                                                                                     | Stable line (Prisma 8 is still RC). Per-domain files reduce merge conflicts.                                                                                                                                                                                                                                 |
| D-06 | TypeScript **6.0.3** (not 7.x)                                                                                                                                                       | `typescript-eslint` 8.76 and `eslint-config-next` 16.5 support `<6.1.0`.                                                                                                                                                                                                                                     |
| D-07 | Local S3: RustFS 1.0.7. Production: managed S3 in an India region.                                                                                                                   | MinIO no longer publishes community images. RustFS is Apache-2.0 and S3-compatible. The app only uses the AWS SDK.                                                                                                                                                                                           |
| D-08 | Ledger tamper evidence via DB triggers: per-tenant audit chain, per-subject consent chain, platform chain, plus periodic checkpoints                                                 | Application bugs cannot skip it. Per-subject chains survive lawful erasure of other subjects.                                                                                                                                                                                                                |
| D-09 | Transactional outbox → BullMQ                                                                                                                                                        | Withdrawal events and webhooks are never lost or sent for rolled-back changes.                                                                                                                                                                                                                               |
| D-10 | Field-level AES-256-GCM for personal data columns (`*_enc`), HMAC-SHA-256 lookup hashes (`*_hash`)                                                                                   | Limits exposure in backups and support. The key version travels inside the ciphertext envelope.                                                                                                                                                                                                              |
| D-11 | Local host ports below 20000                                                                                                                                                         | Hyper-V reserves blocks of the Windows dynamic range (49152–65535) unpredictably.                                                                                                                                                                                                                            |
| D-12 | UUIDv7 primary keys (generated by Prisma)                                                                                                                                            | Time-ordered for index locality. Not guessable in a useful way, and authorisation never relies on that.                                                                                                                                                                                                      |

---

## 5. Runtime architecture

### 5.1 Request path (tenant workspace)

1. Better Auth validates the session cookie (`DATABASE_AUTH_URL`, role `dpdp_auth`).
2. Tenant resolution: the active tenant comes from the session's selected membership, never from
   the request body. Membership, role and scopes are loaded server-side.
3. The RBAC guard checks the permission for the route, the target object's tenant and the scope.
   Client admins, privacy officers, consultants and auditors need an MFA-verified session for
   every action. MFA is optional for department owners. Platform staff always need it.
   Sessions end 8 h after sign-in (Better Auth `expiresIn`, never refreshed, so `/api/auth/*`
   enforces it too) or after 30 min without activity (`sessions.updated_at`, checked by the
   Better Auth before-hook and the `/api/v1` resolver).
4. The service runs inside `withTenant(ctx.db, tx => …)`. The context is minted by `@dpdp/auth`
   from the verified credential (plain objects are rejected). It sets
   `app.tenant_id`/`app.user_id` with `set_config(..., true)` for that transaction only.
   This is safe with pooled connections.
5. State changes write an `audit_events` row and, where needed, an `outbox_events` row in the
   same transaction.

### 5.2 Public paths

| Path                               | Authentication                                                      | Tenant resolution                                    |
| ---------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------- |
| `GET /api/v1/sdk/config`           | Public site key + `Origin` must match a VERIFIED domain             | `app_resolve_site_key()`                             |
| `POST /api/v1/consent/events`      | Short-lived signed SDK token (nonce, anti-replay) or server API key | site key / API key                                   |
| `POST /api/v1/processing/validate` | Server API key (`dpdp_<env>_<prefix>_<secret>`) with scope          | `app_resolve_api_key()` + constant-time hash compare |
| `/p/[slug]` privacy centre         | Data Principal verification (OTP) per request                       | `app_resolve_privacy_centre()`                       |

**CORS (public SDK routes only).** Routes declared `auth: 'site_key'` answer cross-origin browser calls;
nothing else does (session, tenant, platform and API-key routes send no `Access-Control-*` header, not even for a
preflight). `packages/auth/src/cors.ts`:

- The `Origin` must be exactly `scheme://host[:port]` (http/https; no path, userinfo or `null`). The real request is
  checked against **its own application**: `resolveSiteKeyContext` requires the host to be a VERIFIED domain of the
  application the site key belongs to, so another tenant's verified domain, an unverified domain and a missing
  Origin are all refused. Only then is `Access-Control-Allow-Origin: <that origin>` set.
- A preflight carries no `X-Site-Key`, so it is answered when the host is a VERIFIED domain of any ACTIVE application of a
  non-CLOSED tenant (`app_hostname_is_verified(text)`, boolean only). Limitation: this tells a caller whether a hostname
  belongs to some customer; it reveals no tenant, application or key. The real request is still checked as above.
- Never `*`, never `Access-Control-Allow-Credentials`, `Vary: Origin` on every answer, `Max-Age: 600`, allowed request headers
  `content-type`, `x-site-key`, `idempotency-key`, exposed `x-request-id`, `retry-after`.
- D2's SDK routes do not exist yet; the tests register stand-in `site_key` routes.

### 5.3 Database roles

| Role            | Used by                       | Access                                                                                                            |
| --------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `dpdp_owner`    | migrations only (CI/deploy)   | owner; never used at runtime                                                                                      |
| `dpdp_app`      | web + worker tenant workloads | RLS-filtered tenant tables. Ledgers are SELECT/INSERT only. Reference data is read-only.                          |
| `dpdp_auth`     | Better Auth                   | identity tables only (users, sessions, accounts, verifications, two_factors)                                      |
| `dpdp_platform` | Super Admin console           | tenants, subscriptions, entitlements, support grants, invitations, plans, catalogue. **No** tenant business data. |

In the staging compose file the migration role is `dpdp_migrator` instead: it owns the database and the `public` schema,
runs `prisma migrate deploy` in a one-shot container, and is **not** a superuser (cannot create roles or databases, does not
bypass RLS). Local Docker keeps `dpdp_owner` as a superuser. The web and worker never receive the migrator's password.

### 5.4 Background jobs (BullMQ on Redis, `noeviction`)

| Queue           | Producer                  | Purpose                                                                                   |
| --------------- | ------------------------- | ----------------------------------------------------------------------------------------- |
| `outbox`        | poller on `outbox_events` | fan-out to webhooks/notifications/internal handlers                                       |
| `webhooks`      | outbox                    | signed delivery, exponential backoff, dead-letter after N attempts                        |
| `notifications` | services, schedulers      | email/in-app with retries and dedupe keys                                                 |
| `reminders`     | repeatable scheduler      | due dates: requests, grievances, tasks, incident 72 h, retention reviews, evidence expiry |
| `reports`       | API                       | CSV/PDF snapshot generation                                                               |
| `files`         | upload completion         | type detection, ClamAV scan, quarantine → evidence bucket                                 |
| `ledger`        | daily scheduler           | ledger checkpoints, chain verification                                                    |

Each job carries `tenantId` and runs its DB work inside `withTenantJob`. Payloads hold identifiers
only. Every run is recorded in `job_runs`.

**Implemented in `apps/worker` (M33):** queues `outbox-events` (one job per event, jobId = event id),
`notification-delivery` (one job per EMAIL notification) and `reminders` (a daily repeatable scheduler).
The relay claims due `outbox_events` with `FOR UPDATE SKIP LOCKED` through a narrow SQL function,
adds the BullMQ job and marks the event dispatched in one transaction, so two relays never publish the
same event and a re-add of the same id is ignored. A failed publish is retried with exponential backoff
and dead-lettered (`dead_lettered_at`) after `RELAY_MAX_ATTEMPTS`; consumers and deliveries use BullMQ
attempts with backoff, and exhausted jobs stay in the failed set. `reports` (M34) and `files` (malware scan) are
built: see `docs/M34-REPORTS-SCAN.md`. The other queues above (`webhooks`, `ledger`) are not built yet.
Details: `docs/events.md` §6–8.

**D3 governance jobs in `apps/worker` (added by D3, D1 review requested).** Queue `governance`: a
repeatable nightly fan-out (`GOVERNANCE_CRON`, UTC) lists active tenants (`app_active_tenant_ids()`) and
adds one job per tenant and kind (`evidence-expiry`, `retention-review`, `vendor-review`; jobId carries the
UTC day). Each runs the matching `@dpdp/governance` entry point under `withTenantJob` and writes a
`job_runs` row; a failing tenant is retried alone and does not stop the others. The `reminders` queue also
carries the D3 reminder kinds (found with `app_governance_reminder_candidates()`): breach initial notice,
detailed breach report at about 24 h and 6 h left (an hourly scan, `GOVERNANCE_DEADLINE_CRON`, one
notification per incident and stage), retention review due, vendor review due and finding remediation
overdue (daily). Recipients are active CLIENT_ADMIN and PRIVACY_OFFICER members; templates carry a
category and a link only. These jobs create tasks and notifications. They never delete data.

### 5.5 Object storage

Buckets: `dpdp-quarantine` (uploads land here), `dpdp-evidence`, `dpdp-reports`. All are private.
Keys are `t/{tenantId}/{purpose}/{uuid}` (enforced by a CHECK constraint). Uploads use pre-signed
PUT to quarantine with a size limit. The worker then detects the type from magic bytes, runs
ClamAV, computes SHA-256 and moves the object. Downloads use 5-minute pre-signed GET URLs issued
after an authorisation check. Production adds bucket versioning and encryption with KMS keys.

### 5.6 Notifications

One `Notification` row per message with status history, attempts and a dedupe key. Content is
"safe": no sensitive personal data and no attachments, only a link back to the authenticated
app or privacy centre. Mailpit captures all local mail.

Implemented (M33): the worker maps outbox events to notification rows (`tenant.created`,
`invitation.created`, `support_access.requested` / `approved`) and to reminders (trial ending within
72 h, support request in its last 6 h before it lapses), at most one per item, day, user and channel
(`dedupe_key`). Email addresses are resolved at send time from the membership and never stored in
jobs, delivery rows, logs or errors; subjects are fixed text without workspace names; links point to our
own host (`APP_BASE_URL`) and a stored link must be a relative path. Members read their own in-app
notifications and delivery history with `GET /api/v1/tenant/notifications` and mark one read with
`POST /api/v1/tenant/notifications/{id}/read` (permission flag `ownData`: any active member, own rows only).

### 5.7 Integration framework

`Integration` (non-secret config, granted scopes), `EncryptedCredential` (envelope-encrypted
secrets, rotation, revocation), outbox events in, signed webhooks out. P0: web SDK, REST,
webhooks, email, storage, CSV import. P2 connectors (Microsoft 365/Entra, GitHub App, Jira) sit
behind entitlements `integration.<provider>` and use least-privilege scopes, collecting metadata only.

### 5.8 Subscriptions and entitlements

`plans` + `plan_entitlements` + per-tenant `entitlement_overrides` + `usage_counters`. Feature keys are
`module.<ModuleKey>` for every module in `packages/auth/src/modules.ts`, plus `limit.users` and
`limit.applications`. Entitlements are checked server-side, in `can()` (so `defineRoute` enforces it
for every tenant route) and by `requireEntitlement(ctx, key)` for service code.

- **Effective value:** an active, non-expired override, else the current subscription's plan
  entitlement, else denied. A missing or null `limit.*` counts as 0, never as unlimited.
  `module.tenant_admin` is always granted. Denied: 403 `entitlement_required`.
- **Status is computed when read** (`computeBilling`): TRIALING past `trial_ends_at` and
  ACTIVE past `current_period_end` count as EXPIRED. Nothing flips a stored row.
- **Expired tenants** keep read access and tenant admin. Every create, update, delete and approve is
  refused with 402 `subscription_expired`. Data Principal routes (site keys, privacy centre,
  withdrawal) are never blocked by it.
- **`limit.users`** is enforced on invite and accept (ACTIVE memberships plus unexpired PENDING
  invitations), serialised by an advisory lock so parallel requests cannot overshoot.
- **`GET /api/v1/tenant/subscription`** returns plan, status, trial end, effective entitlements and usage.
- **Phase 1 has no payments.** Super Admin activates a plan or extends a trial by hand
  (`PUT /admin/tenants/{id}/subscription`) and may set per-tenant overrides with a reason and optional expiry.
- **PLACEHOLDER - pending product owner:** the seeded plans (TRIAL, STARTER, PROFESSIONAL) grant every
  `module.*` key with `limit.users` 5/10/50 and `limit.applications` 1/3/10. These numbers and the
  all-modules-everywhere rule are placeholders until the product owner decides the packaging. The seed
  only inserts missing rows, so changing them later never overwrites a plan someone has edited.
  `usage_counters` is not written yet: usage is counted live.

### 5.9 Super Admin and support access

Platform routes use `auth: 'platform'`, require MFA and write a `platform_audit_events` row for every
action (ids, enums and counts only; reasons and notes stay on their own rows, the audit holds lengths).
`SUPER_ADMIN` has every platform action; `OPERATOR` has `tenants.manage` (suspend, reactivate) but not
`plans.manage`; `SUPPORT` can read tenants and request support access.

- **Suspend** (reason required) stores the previous status; **reactivate** restores it (CONFIGURING if none
  was recorded, never ACTIVE by guess). A SUSPENDED tenant's members keep **read** (GET) access on every route their role
  permits, plus `export` and the essential-rights routes (privacy centre, withdrawal, marked
  `essentialRights` on the route permission; those routes arrive with the privacy module). Every write
  (create, update, delete, approve, manage, including tenant administration) returns 403 `tenant_suspended`.
  OFFBOARDING behaves the same way.
- **Support access:** staff request (reason, 1–480 minutes; a request nobody decides within 24 h lapses,
  reported EXPIRED at read time, and approving it is 409 `request_lapsed`) → a tenant CLIENT_ADMIN approves (optionally
  `allow_write`), denies, or later revokes → staff enter with `PUT /session/tenant`. Without an APPROVED,
  unexpired grant staff get 404 on tenant routes. The grant is re-checked on every request. Access is
  read-only (plus create/update if `allow_write`); never delete, approve, export or manage. Each step is
  written to both the platform ledger and the tenant ledger, and every request made under a grant writes
  `support_access.used` to both.
- **Provisioning staff:** there is no sign-up or API for staff. Locally, `pnpm db:grant-staff <email> [role]` inserts the
  `platform_staff` row with the owner connection (refuses `NODE_ENV=production`); in production staff go through the reviewed
  onboarding process.
- **Platform ledger** can be verified end to end with `GET /api/v1/admin/audit/verify`.

### 5.10 Web app (`apps/web`)

Next.js 16 App Router, Tailwind 4 and `@dpdp/ui` (shadcn-style components written by hand, not generated by the CLI).
It is one process: `/api/v1/[[...path]]` and `/api/auth/[[...all]]` hand the request to the same `createRouter()` and
Better Auth handler from `@dpdp/auth`; no route logic is duplicated. Server components call the router in-process
(`src/lib/api.ts`) with the visitor's cookies; client components `fetch('/api/...')`.

- **Access is decided on the server.** Every page calls `requireMe()` / `requireWorkspace()` / `requireStaff()`
  (`src/lib/session.ts`), built on `GET /me`. `/me.platform_role` (null for non-staff) tells the console which staff
  role applies; `/admin` is a 404 for everyone else. The UI hides actions the role cannot use (`roleMay`, derived from
  `ROLE_GRANTS`), but that is presentation only: the API refuses the call regardless.
- **Page status codes.** A page answers with the real HTTP status, which monitoring and the gates read: an unknown URL,
  an object the visitor may not see (another workspace's, or none) and `/admin` for non-staff are 404 (`notFound()`); a
  workspace page the member's role does not include is 403 (`AccessDenied` calls `forbidden()`, `experimental.authInterrupts`;
  `(app)/forbidden.tsx` shows the notice). When the API did not return a page's data, the page answers with the API's
  status through `failPage` (`src/lib/page-status.ts`): 403 and 404 as above, 401 back to sign-in, and a 5xx, a failed
  call or any other answer is an error, HTTP 500 and the error page, never the no-access notice
  (`test/page-status.test.tsx`). The workspace has no `loading.tsx`: a loading boundary sends the page's 200
  before the page decides, so its not-found and forbidden pages would answer 200 (`e2e/status-codes.spec.ts`).
- **Flow:** sign-up → verify email → sign-in → TOTP setup (MFA roles) → terms → create workspace → workspace home. Staff
  without a workspace go to `/admin`. A `next` parameter is accepted only if it is a path inside the app (`safe-next.ts`).
- **Security headers** come from `src/proxy.ts`: CSP with a per-request nonce and `'strict-dynamic'` (no
  `'unsafe-inline'` for scripts; `style-src` uses the nonce too), `connect-src 'self'` plus the object store's origin
  (`S3_ENDPOINT`, else `https://*.s3.<S3_REGION>.amazonaws.com`) for signed document uploads, `frame-ancestors 'none'`, `base-uri 'none'`,
  `no-referrer`, `nosniff`, COOP/CORP, Permissions-Policy, HSTS when `APP_BASE_URL` is https. The nonce requires
  dynamic rendering (the root layout calls `connection()`), so pages are not statically cached.
- **Password reset** (Better Auth's own flow). "Forgot your password?" on sign-in leads to `/forgot-password`, which calls
  `POST /api/auth/request-password-reset` and always shows one neutral message. Better Auth answers an unknown address with
  the same 200, and the email is sent in the background, so neither the answer nor its timing reveals an account. The emailed
  link `/reset-password?token=…` (valid 1 hour, works once) opens a form that posts the token and the new password in the
  body to `POST /api/auth/reset-password`. The page removes the token from the address bar and never puts it in a link.
  Better Auth applies the sign-up length rule (`packages/auth/src/password-policy.ts`), deletes every session of the user
  (`revokeSessionsOnPasswordReset`) and leaves the second factor in place, so TOTP is still asked at the next sign-in.
  `onPasswordReset` writes `user.password_reset` (user id and `sessionsRevoked` only) to the audit ledger of each workspace
  where the user is an active member. Limits: 5 a minute per IP on both endpoints, 3 an hour per address on requests. It does
  not sign the user in, reset or bypass MFA (a lost authenticator needs a backup code), email the user that the password
  changed, or write an audit row for a user with no workspace (only a log line with the user id).
- **No secrets in URLs.** Every form holding a password, a one-time code or the address a code goes to says
  `method="post"`, so a browser whose script has not started submits it in the body, never the query string; the proxy
  answers such a POST to a page (no `next-action` header) with 303 back to the page, unread. `next dev` drops the request
  line of any URL with a password, token, code, otp, secret or email parameter and of the sign-in, sign-up, password reset,
  MFA, invitation and portal-verification routes with a query (`src/lib/request-log.ts`); `@dpdp/logging` redacts the same parameters.
- **CSRF:** cookies are HttpOnly, SameSite=Lax, Secure in production; a cookie-authenticated write must carry
  `Origin` equal to `APP_BASE_URL` (403 `invalid_origin` otherwise), and Better Auth checks `trustedOrigins`.
- **Secrets:** server-only modules import `server-only`; only `NEXT_PUBLIC_*` could reach a bundle and none is used.
  The e2e suite scans `.next/static` and rendered pages for every secret in `.env`.
- **webpack, not Turbopack:** the workspace packages use NodeNext `./x.js` specifiers for `.ts` files, which Turbopack
  cannot resolve. `next.config.ts` sets `resolve.extensionAlias` and `transpilePackages`; `@next/env` loads the repository
  `.env` (with `forceReload`).
- **Translation-ready UI (M35).** Every visible string comes from `messages/en.json` (English is the source catalogue)
  through `getT()` (server, `src/i18n/server.ts`) or `useT()` (client, `src/i18n/client.tsx`); `t.rich` renders
  `<tag>…</tag>` markers as React elements, never as HTML. The UI locale is negotiated per request (cookie `dpdp_locale`,
  then `Accept-Language`) among `UI_LOCALES`: platform-APPROVED languages that have a catalogue, so English only today, and
  `<html lang>` follows it. The ESLint rule `dpdp/no-hardcoded-ui-strings` (`apps/web/eslint/`) fails on new prose in JSX
  text, string attributes such as `title`/`placeholder`/`aria-label`, and `setError('…')`-style calls in `src/`; the Vitest
  suite (`apps/web/test/`) fails on a `t('…')` key, `*_KEY` table value or plural missing from the catalogue, and checks
  that an unknown key throws. API error messages are English: the UI shows them only while it is in English, and otherwise
  shows its own translated fallback (`describeError`).
- **Empty states** say what is not built yet (privacy modules); no figure is shown that is not read from the API.
- **Look and theme.** `packages/ui/src/styles.css` holds the design tokens (brand "DPDP A Robo", Aurora palette) for light
  and dark; text pairs meet WCAG AA. A small script in the root layout (`ThemeScript`, with the CSP nonce,
  `src/lib/theme.ts`) sets `<html data-theme>` before first paint from the system setting or the choice stored on the
  device by the theme toggle. It is only in the server HTML: when React renders the root in the browser instead (a 404
  or an error page), it sets the theme from an effect, because React never runs a `<script>` it creates.
  Fonts (Plus Jakarta Sans, Inter; OFL) are self-hosted from `src/app/fonts`, so `font-src 'self'` holds. Charts are SVG
  with attribute geometry (no inline styles under the CSP). The public privacy centre adjusts a tenant's colours per theme
  to stay readable (`src/lib/portal-theme.ts`) and does not use the product gradient.
- **Tests:** Playwright (`apps/web/e2e`) runs the production build with the worker, against `dpdp_test_e2e`, Redis db 3 and
  port 13100: onboarding, invitations and role limits, the Super Admin console, and security (CSP, cookies, CSRF, CORS,
  secrets). `pnpm e2e:screenshots` regenerates `docs/screenshots/`.

### 5.11 Compliance engine (`packages/compliance`)

One service for M27 (DPDP assessment), M36 (Rule 6 safeguards structure), M37 (implementation tasks) and
M40 (readiness), on the existing `30-compliance` schema. It contains **no statutory content**: the catalogue
(requirements, controls, questions, rules) is data the GRC owner supplies (`docs/CATALOGUE_FORMAT.md`).

- **Catalogue (platform staff, M01).** `dpdp-catalogue/1` JSON/YAML is validated with Zod and imported as `DRAFT`
  (all or nothing, `422 invalid_catalogue` with every issue); publishing (`APPROVED`, SUPER_ADMIN, with an explicit
  GRC-approval confirmation) makes it immutable **in the database** (triggers); `RETIRED` is final. Runs as
  `dpdp_platform`, which sees no tenant data.
- **Assessment (tenant).** Pinned to one `APPROVED` version (trigger-enforced). One open assessment per workspace;
  archiving closes it so version + 1 can start. Answers are validated against the question's type; the engine derives each
  control's applicability with three-valued logic: rule holds → `APPLICABLE`; cannot hold → `NOT_APPLICABLE_PROPOSED`
  (an approver confirms with a rationale; the database refuses an approval without approver and rationale); an answer
  missing → `UNDETERMINED` (status stays `UNKNOWN`, never "not applicable").
- **Control state machine** (`state-machine.ts`): UNKNOWN → GAP/PARTIAL/IN_REVIEW; GAP ↔ PARTIAL; → IN_REVIEW →
  VERIFIED/FAILED; VERIFIED → EXPIRED. Every change is a row in the append-only `control_status_events` (actor, reason).
  VERIFIED, FAILED and EXPIRED need `approve`; VERIFIED also needs valid evidence from the **`EvidencePort`**.
- **Separation of duties** (product owner decision, 21 Dec 2026): the person who submitted a control for review may not
  verify it while the workspace has more than one approver (active `CLIENT_ADMIN` + `PRIVACY_OFFICER`; `409
verifier_must_differ`); with one, self-verification needs `confirm_self_verification: true` and is recorded
  (`self_verified`, audit metadata `selfVerified`). The trigger `app_guard_control_review` enforces the same rule and
  records `review_submitted_by_id` / `verified_by_id` from the session user, so a direct update cannot bypass it.
- **Evidence port.** D3 owns evidence. The engine asks `EvidencePort.validEvidence(db, tenant, controlIds, now)`:
  `InMemoryEvidencePort` for tests; the server's default adapter (`createEvidenceLinksPort`) is a read-only query of
  `evidence_links` → `evidence` (ACCEPTED and unexpired), implementing the rule stated on the `Evidence` model.
  `TODO(D3)`: replace it when M29/M38 land. A VERIFIED control whose evidence lapses is read as EXPIRED at once and
  recorded (SYSTEM event) the next time anything writes; there is no expiry job yet.
- **Tasks (M37).** Generated once per applicable, not-yet-verified control (`tasks.dedupe_key = 'control:<id>'`, unique
  per tenant, `createMany skipDuplicates`, advisory-locked). Completing a task never changes its control.
- **Readiness (M40).** score = verified applicable ÷ all applicable (undetermined and merely proposed N/A stay in the
  denominator; only an **approved** N/A leaves it). Any open mandatory control blocks "ready for final assessment", as
  does any undetermined control and an assessment with nothing applicable. Snapshots store the catalogue version, counts,
  blockers and a limitations list. Every surface labels it "Readiness score, not a legal opinion".
- **API/RBAC.** Entitlement `module.compliance`. `CLIENT_ADMIN`/`PRIVACY_OFFICER` run it; `CONSULTANT` contributes (no approve);
  `DEPARTMENT_OWNER` sees and updates only controls/tasks they own (route flag `objectScoped`); `AUDITOR` reads under an audit
  scope. Cross-tenant ids answer 404. Audit and outbox payloads hold ids, enums and counts, never reasons or rationales
  (events `assessment.started`, `control.status_changed`, `task.status_changed`, `readiness.snapshot_created`).
- **Web.** `/compliance` (overview, questionnaire, controls + detail, tasks, readiness). With no approved catalogue and no
  assessment the module shows only "No approved catalogue loaded yet".
- **Catalogue console (platform staff).** `/admin/catalogues` lists every version per framework (status, imported,
  effective, approved at and by whom) and imports a `dpdp-catalogue/1` document by upload or paste: a refused document
  shows each `invalid_catalogue` issue with its path, an accepted one opens its draft. `/admin/catalogues/[id]` shows the
  version's counts and its full content (`GET /admin/catalogue/versions/{id}/content`: questions, requirements, controls,
  applicability rules, exactly as imported). SUPER_ADMIN (`catalogue.manage`) publishes a draft only after ticking the GRC
  approval (`confirm_grc_approval`), discards a draft, or retires an approved version after a confirmation; the page says
  an approved version is immutable. Other staff (`catalogue.read`) see the same pages read-only; the API refuses them.

### 5.12 Policies and documents (M28, `packages/compliance/src/documents`)

The platform writes **no policy or template text**. Templates are imported exactly as the GRC owner supplies them; tests
use synthetic `TEST-TEMPLATE-*` content.

- **Template library (platform staff).** `POST /admin/templates` imports one Markdown version of a template code as `DRAFT`
  (`catalogue.manage`, SUPER_ADMIN). The only placeholders are the _content_ ones, filled when a draft is generated
  (`organisation_name`, `responsible_owner`, `scope`, `references`), and the _record_ ones, filled from the document's
  record when a version is approved (`version`, `approval_date`, `effective_date`, `review_date`); any other name, or a stray
  `{{`/`}}`, is refused (`422 invalid_template` with every issue). Approval needs `confirm_grc_approval: true`; an approved
  version is immutable in the database (trigger) and `RETIRED` is final. Each template maps to control-definition codes;
  the mapping only _suggests_ links to workspaces.
- **Tenant documents.** A document is either generated from an approved template version (an editable Markdown draft;
  `organisation_name` comes from the tenant profile's legal name, else the workspace name; the others from the form) or an
  upload of the client's own approved document: a signed PUT to the quarantine bucket, then `upload-complete` (size and
  type checked from the stored bytes), then the malware-scan queue; a file version can be approved or downloaded only once
  its scan is `CLEAN` (enforced by the trigger too). Each document has an owner, a review date and a version history.
- **Workflow.** DRAFT → submit (content placeholders must be filled) → IN_REVIEW → approve or return with a note →
  APPROVED → publish (the previous published version becomes SUPERSEDED) → … → ARCHIVED (final). Approvers are active
  `CLIENT_ADMIN` + `PRIVACY_OFFICER` members: with more than one, the submitter may not approve (`409
approver_must_differ`); with one, self-approval needs `confirm_self_approval: true` and is recorded (`self_approved`).
  At approval the record placeholders are filled into the stored body and its SHA-256 is recorded; the approved row never
  changes again (only its write-once publish stamp is set).
- **Controls.** `PUT /documents/{id}/controls` links controls of the workspace's assessment. **A link never changes a
  control's status and is not evidence**; the UI says so on the document list, the editor and the links panel. Verifying a
  control stays the reviewed path of §5.11.
- **Exports and reminders.** PDF and Markdown of an approved version are report jobs (`ReportType DOCUMENT`, formats `PDF`
  / `MARKDOWN`) made by the reports worker (`report.requested`, `report_type` `DOCUMENT_PDF` / `DOCUMENT_MARKDOWN`).
  The daily reminder sweep sends `document_review_due` to the owner (else the client admins) 14 days before the review
  date, once per review date.
- **RBAC.** Module `compliance` (entitlement `module.compliance`): create/update for authors, `approve` for approving,
  returning, publishing and archiving, `export` for downloads; `DEPARTMENT_OWNER` works only on documents they own; an
  `AUDITOR` reads under an audit scope. Cross-tenant ids answer 404. Audit metadata holds ids, enums and counts (no text,
  no hashes).
- **Web.** `/documents` (list, filter), `/documents/new` (template or upload), `/documents/[id]` (details, editor, preview
  rendered from parsed blocks as text nodes, workflow, file and scan state, control links, downloads, history),
  `/admin/templates` (import, view text, approve with the GRC confirmation, retire, control mapping).

### 5.13 Languages and the notice-locale contract (M35, `packages/i18n`)

- **Platform languages.** `PLATFORM_LANGUAGES` lists English (`en-IN`, `APPROVED`) and the 22 Eighth Schedule languages
  (`NOT_YET_AVAILABLE`). A language becomes `APPROVED` only by a code change once its catalogue has been translated and
  reviewed; Phase 1 ships English only. Names are shown in English.
- **Tenant settings.** `GET/PUT/DELETE /tenant/languages[/{locale}]` (`tenant_admin`; changes by CLIENT_ADMIN). Only an
  APPROVED language can be enabled (`409 language_not_available`); the default (`tenant_profiles.default_locale`, else
  `en-IN`) is always enabled and cannot be disabled (`409 default_language`). Rows live in `tenant_languages` (RLS).
- **Contract for D2's versioned notices (`notice_versions.locale`).** D2 uses these helpers and adds no locale logic of
  its own. `TenantLocaleSettings` = `{ defaultLocale: tenant_profiles.default_locale, enabledLocales: tenant_languages
locales where is_approved }`, read inside `withTenant`.
  - `usableTenantLocales(settings)`: the locales the tenant may publish in and show, default first; a language the
    platform does not (or no longer) approve is never included.
  - `assertNoticeLocale(locale, settings)`: call before creating a notice version; returns the canonical tag to store
    (`normalizeLocale`) or throws `NoticeLocaleError` (`invalid_locale`, `language_not_available`,
    `language_not_enabled`), which the route maps to 400/409.
  - `noticeLocalesForDataPrincipal(settings, publishedLocales, { requested, acceptLanguage })`: which published version a
    Data Principal sees (explicit choice, then `Accept-Language`, then the tenant default), or `null` when no usable
    locale is published. It is built on `negotiateLocale`, the same negotiation the web UI uses.
  - Notice text is the tenant's content; the platform supplies no translation of it.

---

## 6. Dependency versions (exact, pinned)

Installed and verified in the foundation (`pnpm install`, typecheck, lint, migrations):

| Package                                                          | Version                            |
| ---------------------------------------------------------------- | ---------------------------------- |
| Node.js / pnpm                                                   | 26.15.0 / 12.29.0                  |
| typescript                                                       | 6.0.3                              |
| prisma, @prisma/client, @prisma/adapter-pg                       | 7.10.1                             |
| pg / @types/pg                                                   | 8.23.1 / 8.23.1                    |
| eslint / @eslint/js / typescript-eslint / eslint-config-prettier | 10.17.0 / 10.0.1 / 8.76.0 / 10.2.0 |
| prettier                                                         | 3.10.3                             |
| tsx / dotenv / @types/node                                       | 4.23.16 / 18.0.10 / 26.6.12        |
| better-auth                                                      | 1.7.30                             |
| zod                                                              | 4.6.7                              |
| ioredis                                                          | 6.2.0                              |
| nodemailer / @types/nodemailer                                   | 10.6.7 / 8.0.2                     |
| vitest / vite                                                    | 5.1.2 / 8.4.4                      |
| openapi-typescript / yaml                                        | 7.13.0 / 2.9.1                     |

`openapi-typescript` 7.13.0 declares a peer of `typescript ^5.x`. It runs correctly on 6.0.3
(generation and typecheck pass), so `pnpm-workspace.yaml` overrides that one peer to 6.0.3.

CI (`.github/workflows/ci.yml`), actions pinned by commit SHA: `actions/checkout` v7.0.1,
`pnpm/action-setup` v6.1.1, `actions/setup-node` v7.2.0. Secret scan: `gitleaks` v8.30.1
(container `ghcr.io/gitleaks/gitleaks:v8.30.1`).

Selected for later steps. Peer ranges were checked against the npm registry on 17 Dec 2026.
Each is pinned when its step installs it:

| Package                                                         | Version                        | Step  |
| --------------------------------------------------------------- | ------------------------------ | ----- |
| next / eslint-config-next                                       | 16.5.3 / 16.5.3                | 7     |
| react / react-dom                                               | 19.3.1                         | 7     |
| @types/react / @types/react-dom                                 | 19.3.4 / 19.3.0                | 7     |
| tailwindcss / @tailwindcss/postcss                              | 4.3.5                          | 7     |
| shadcn (CLI)                                                    | 4.24.1                         | 7     |
| lucide-react / class-variance-authority / clsx / tailwind-merge | 1.94.0 / 0.7.1 / 2.1.1 / 3.7.3 | 7     |
| bullmq                                                          | 6.7.15                         | jobs  |
| @aws-sdk/client-s3 / @aws-sdk/s3-request-presigner              | 3.1191.0                       | files |
| pino                                                            | 10.4.0                         | 7     |
| @vitest/coverage-v8                                             | 5.1.2                          | 10    |
| @playwright/test                                                | 1.66.0                         | 10    |

Docker images: `postgres:18.7-alpine3.25`, `redis:8.6.10-alpine3.23`, `rustfs/rustfs:1.0.7`,
`axllent/mailpit:v1.35.1`, `amazon/aws-cli:2.32.5`, `clamav/clamav:1.5.5` (profile `scan`).

Prisma's preinstall prints "Prisma only supports Node.js 20.19+, 22.12+, 24.0+". Its own
`engines` field (`>=24.0`) accepts Node 26, and generate, migrate and the client all ran
successfully on 26.15.0. If a runtime issue appears, the fallback is Node 24 LTS.

---

## 7. API standards (contract: `docs/openapi.yaml`, events: `docs/events.md`)

- Prefix `/api/v1`. JSON with **snake_case** keys. Contract-first: `docs/openapi.yaml` (OpenAPI 3.1)
  is the source; `pnpm --filter @dpdp/shared-types generate` produces the TypeScript types, and
  CI fails if they are stale. Operations carry `x-status: implemented | planned`; a contract test
  checks that every implemented operation matches a served route (method, path, auth, permission).
- `request_id` in the error envelope equals the `X-Request-Id` response header.
- Error envelope `{ "error": { "code", "message", "request_id", "details?" } }` with statuses
  400/401/403/404/409/422/429. A 404 is returned for objects in another tenant (no existence leak).
- Cursor pagination (`?cursor=&limit=`, default 50, max 100; response `{ data, next_cursor }`). UTC ISO-8601 timestamps. `Idempotency-Key`
  required on create/consent endpoints (`idempotency_records`).
- Arbitrary `tenant_id` input is rejected. API keys never appear in browser code.
- Rate limits in Redis per IP, per site key, per API key and per user. `Retry-After` on 429.

---

## 8. Security architecture (blueprint §16 gates)

| Gate                                              | Implementation                                                                                                                                                   | Status                                                                                            |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Tenant authorisation on every endpoint/object/job | RBAC guards + `withTenant` + RLS + composite FKs                                                                                                                 | Done for Step 6 routes and job helper (tests)                                                     |
| Cross-tenant negative tests                       | `db:verify-security` B0–B7, B13 + per-route tests + the T02 sweep of every implemented route (from the contract), jobs and pages. Mapping: docs/RELEASE_GATES.md | Done for implemented routes; webhooks, portal and SDK routes when built                           |
| Separate operator privileges                      | `dpdp_platform` role + time-bound `support_access_grants` (request/approve/revoke, audited in both ledgers)                                                      | Done (M01)                                                                                        |
| Signed short-lived file URLs                      | 300 s pre-signed URLs after an authz check                                                                                                                       | Scan queue + ClamAV client built; needs a real daemon before live data (docs/M34-REPORTS-SCAN.md) |
| Encryption                                        | TLS in transit. Managed encryption at rest. Envelope AES-256-GCM (`@dpdp/crypto`). KMS in production.                                                            | Helpers + tests done. KMS adapter pending.                                                        |
| Session expiry, admin MFA, revocation             | Better Auth: 8 h absolute (also on /api/auth/\*), 30 min idle, TOTP per session for MFA roles + staff                                                            | Done (T03 Vitest)                                                                                 |
| Rate limits, CSRF, CSP, XSS-safe notices          | Redis limiter, SameSite+origin checks, strict CSP, structured notice content (no raw HTML)                                                                       | Auth limits, origin check, CSP done (web e2e)                                                     |
| Anti-replay                                       | Nonce + short-lived SDK tokens, idempotency keys                                                                                                                 | Step 8 (D2)                                                                                       |
| Upload scanning/quarantine                        | Quarantine bucket, magic-byte detection, ClamAV                                                                                                                  | Not started (evidence/file step)                                                                  |
| Tamper-evident consent records                    | Per-subject hash chain, append-only privileges + triggers, checkpoints                                                                                           | Done and verified (B8–B12, B17)                                                                   |
| Audit logging                                     | Per-tenant hash-chained `audit_events`, platform chain                                                                                                           | Done and verified                                                                                 |
| No raw PII in logs/AI                             | pino redaction, lookup hashes, audit metadata guard, policy in CLAUDE.md                                                                                         | Hashes + audit guard done. pino in Step 7.                                                        |
| Secrets                                           | `.env` git-ignored. `setup-env.ps1` generates local secrets. GitHub secret scanning + gitleaks in CI.                                                            | CI workflow with gitleaks added.                                                                  |
| Backups and restore                               | Managed PITR + logical backup. Restore drill before go-live (T11).                                                                                               | Runbook in Step 12                                                                                |
| Website scanner SSRF                              | Disabled unless sandboxed. Verified domains only. Private IP ranges blocked.                                                                                     | P2                                                                                                |

---

## 9. Environments

| Env        | Purpose                                             | Data                       |
| ---------- | --------------------------------------------------- | -------------------------- |
| local      | Docker Compose                                      | synthetic only             |
| CI         | GitHub Actions service containers                   | synthetic only             |
| staging    | integrated build from 26 Dec                        | synthetic only             |
| production | from 1 Jan 2027, only after all critical gates pass | real client data under DPA |

India-region hosting is preferred for staging and production. Confirm contractual and sector
obligations.

**Staging operations (hosting not decided).** Provider-neutral Docker images for the web app, the worker and the migration job
(`apps/web/Dockerfile`, `apps/worker/Dockerfile`, `packages/database/Dockerfile`), a Compose stack (`infrastructure/staging/`),
liveness and readiness endpoints (`GET /api/health`, `GET /api/ready`; the worker serves `/health` and `/ready` on
`WORKER_HEALTH_PORT`), structured redacted JSON logs (`packages/logging`), encrypted backup and restore scripts with a restore
drill (`infrastructure/backup/`), and `docs/RUNBOOK.md`. `pnpm release:check` runs every gate and builds the images; CI scans the
images and Dockerfiles with Trivy and fails the build on a high or critical finding that has a fix.
