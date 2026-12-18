# D2: M15 Data Principal rights requests and M16 grievances

Branch `feature/consent-sdk` -> `develop`. Commits on top of the M14 work, in order: **OTP hardening**,
**schema support (needs D1 review)**, **worker deadline job (needs D1 review)**, **M15**, **M16**.

## M15 routes (`@dpdp/privacy`; contract-tested against `docs/openapi.yaml`)

| Route                                                 | Auth                                                               | Notes                                                                                                                                         |
| ----------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /public/privacy-centres/{slug}/me/requests`     | portal session (`privacy_request` purpose) + `X-CSRF-Token`        | ACCESS, CORRECTION, COMPLETION, UPDATING, ERASURE, NOMINATION; details <= 5,000 chars, encrypted; starts VERIFIED; ref `PR-<year>-<6 digits>` |
| `GET /public/.../me/requests`, `/me/requests/{id}`    | portal session                                                     | only the subject's own requests, with OUTBOUND communications                                                                                 |
| nominations (via the request body)                    | portal session                                                     | nominee name and contact encrypted; one ACTIVE per principal (partial unique index); revoke marks REVOKED                                     |
| `POST /privacy-requests`                              | session, `create privacy_requests` (PRIVACY_OFFICER, CLIENT_ADMIN) | manual intake (EMAIL, PHONE, POST, IN_PERSON): RECEIVED -> IDENTITY_PENDING                                                                   |
| `GET /privacy-requests`, `GET /privacy-requests/{id}` | session, `privacy_requests` module                                 | cursor list; filters status, type, assignee, overdue; DEPARTMENT_OWNER sees assigned items only; decrypting reads are audited                 |
| `PATCH /privacy-requests/{id}`                        | same                                                               | actions: verify_identity, assign, start, approve_action, refuse (reason >= 20), respond, close, reopen, escalate                              |

### State machine (`packages/privacy/src/case-machine.ts`)

Pure function `applyCaseAction`, same transition design as D3's rights table, mapped onto `PrivacyRequestStatus`:
RECEIVED -> IDENTITY_PENDING -> VERIFIED -> ASSIGNED -> IN_PROGRESS -> APPROVED_ACTION | REASONED_REFUSAL -> RESPONSE -> CLOSED.
Reopen and escalate keep history (event rows are append-only). Invalid transitions return 409 with the current status.
**It should move to a shared package once D1 accepts D3's proposal.**

Every transition writes an event row, an audit event (ids and enums only) and an outbox `privacy_request.status_changed`.
ERASURE `approve_action` also emits `privacy_request.erasure_approved` (in `docs/events.md` and the spec webhooks). **No D3 table is written.**

### Due date

No statutory period is hard-coded. `due_at = received_at + tenant_profiles.rights_response_days` (new nullable column, no default).
When unset, `due_at` is null and the API returns an "SLA not configured" flag.

## M16 routes

| Route                                                  | Auth                                | Notes                                                                                                                     |
| ------------------------------------------------------ | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `POST /public/privacy-centres/{slug}/me/grievances`    | portal session (`grievance`) + CSRF | category, description (encrypted), optional `privacy_request_id` (must be the same subject's); ref `GR-<year>-<6 digits>` |
| `GET /public/.../me/grievances`, `/me/grievances/{id}` | portal session                      | own grievances only                                                                                                       |
| `GET /grievances`, `GET /grievances/{id}`              | session, `read grievances`          | list and detail, decrypting reads audited                                                                                 |
| `PATCH /grievances/{id}`                               | session, `update grievances`        | assign, start, resolve{summary}, escalate, close, reopen; history in `grievance_events`                                   |

`due_at = received_at + tenant_profiles.grievance_sla_days`. The database already enforces 1-90 (`ck_grievance_sla_max_90`);
publishing a centre with an invalid value is refused (`grievance_sla_invalid`). Outbox: `grievance.created`, `grievance.status_changed`.

## Worker (needs D1 review) `apps/worker/src/case-deadlines.ts`

Hourly (`CASE_DEADLINE_CRON`), `withTenantJob`, existing notification queue. Reminder to the assignee (client admins if unassigned)
at 7 days and 1 day before `due_at`, one per threshold (dedupe key `case:<kind>:<id>:<threshold>`). Overdue grievances are escalated
once (compare-and-set, SYSTEM event, outbox); overdue rights requests that have a `due_at` are flagged. Idempotent.
Data Principal emails carry no case content, only a link to the privacy centre.

## Security and data handling

- Tenant comes from the portal session or staff membership only. Cross-tenant ids return 404.
- Free text (details, descriptions, nominee data, communications) is encrypted with `<tenantId>:<table>.<column>`; staff-authored text in
  plain `text` columns (refusal reason, notes, summaries) is sealed as `enc1:` envelopes.
- Audit, outbox and notification payloads hold ids and enums only (tested). Staff routes refuse portal, site-key and API-key credentials.
- Concurrency: compare-and-set on `updatedAt`; reference clashes retry the transaction.

## Verification

Run on the final tree: `pnpm --filter @dpdp/shared-types generate` (no diff), `lint`, `typecheck`, `format:check`, `db:deploy` (no pending),
Prisma drift check (none), `db:verify-security` (37/37), `pnpm test` (584 tests, baseline 539), Playwright SDK test (3/3, `DPDP_E2E=1`).

## Limitations

- No document upload; identity is verified by staff with DOCUMENT_REVIEW or MANUAL_OTHER plus a note.
- No UI (`apps/web` is not merged). API only.
- Erasure execution is D3 (M23). D2 only emits `privacy_request.erasure_approved`.
- No `Idempotency-Key`; phone OTP not implemented; no acknowledgement email on creation (only on status changes).
- Grievance categories (NOTICE, CONSENT, RIGHTS_REQUEST, DATA_ACCURACY, SECURITY, OTHER) are my proposal; the GRC owner should confirm.
- No endpoint sets `rights_response_days` or `grievance_sla_days` (tenant profile settings are D1's).
- `portal_verifications.email_enc` rows are never purged (no retention job).
- Rights staff routes use the router gate `ownData: true` plus an in-handler `can()` decision, so platform support staff under a support grant cannot use them.
- The deadline job adds `@dpdp/crypto` to the worker (lockfile +3 lines).

## Questions

**D1:** (1) first-class owner-scoped route check instead of `ownData`; (2) review the migration (`rights_response_days`, `email_enc`,
partial unique index, `app_case_due_candidates`); (3) review the worker changes and `PUBLIC_BASE_URL`; (4) a tenant-profile settings endpoint;
(5) purging `portal_verifications`; (6) CORS for the public routes (the test-site shim stays dev-only); (7) PR #4 conflicts in `docs/openapi.yaml`,
`docs/events.md`, `openapi.ts` and `pnpm-lock.yaml`: I will merge develop after it lands, resolve by hand, regenerate and re-run Playwright.

**D3:** move the state machine to a shared package once D1 accepts your proposal; consume `privacy_request.erasure_approved`.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
