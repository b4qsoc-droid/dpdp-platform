# D2: M10 consent ledger, withdrawal, validation, legacy import, sdk/config token

Branch `feature/consent-sdk` -> `develop`. Three commits: the rbac change, the http header change
(each needs D1 review, each separate) and the M10 feature.

## Routes (all in `@dpdp/consent`, contract-tested against `docs/openapi.yaml`)

| Route                                                                                            | Auth / permission                                                | Notes                                                                                                                                            |
| ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /sdk/config`                                                                                | site key + verified Origin, `notices:read`                       | Published WEB notice (locale or earliest published), APPROVED purposes, `sdk_token` (15 min, HMAC), `Cache-Control: private, max-age=60`, `Vary` |
| `POST /consent/events`                                                                           | site key + `sdk_token`, or API key `consent:write`               | One receipt, one event + outbox row per decision, hashed idempotency, Redis nonce, rate limit                                                    |
| `POST /consent/withdraw`                                                                         | site key + subject-bound `sdk_token`, or API key + `subject_ref` | WITHDRAWN event + receipt + `consent.withdrawn`; 409 without a GRANTED state                                                                     |
| `POST /processing/validate`                                                                      | API key `consent:read`                                           | ALLOW / DENY / REVIEW, always writes `processing_decisions`, returns `decision_id`                                                               |
| `POST /consent/imports`, `POST .../{id}/validate`, `POST .../{id}/approve`, `GET .../{id}`       | session; officer uploads, a different CLIENT_ADMIN approves      | CSV, max 10,000 rows, report = row numbers + codes only                                                                                          |
| `GET /consent/subjects/{subject_id}/events`, `GET /consent/receipts/{id}`, `GET /consent/states` | session, `consent:read`                                          | cursor lists for the ledger UI                                                                                                                   |

## Verification (all run on this branch)

- `pnpm lint` clean, `pnpm typecheck` clean, `pnpm --filter @dpdp/shared-types generate` (no diff after commit).
- `pnpm test`: crypto, shared-types, database 36, auth 68, consent 110 (25 new route tests, 13 new unit tests) all pass.
- `pnpm db:verify-security`: 28/28 PASS.
- T05 (grant A + required, decline B in one request: 3 events, 1 receipt; replay: same receipt, no new rows; withdraw -> validate DENY in the same test), T04 (V1 consent still points at V1 after V2 is published), `app_verify_consent_chain` ok for every subject, raw `Idempotency-Key` / `subject_ref` absent from every ledger/outbox/audit row and captured log.
- Denied: other tenant's site key and origin, expired / tampered / foreign / wrong-origin / wrong-subject token, unverified origin, required purpose declined, site key on `/processing/validate`, API key without scope, read-only key writing, nonce reuse (409), cross-tenant 404s, self-approval, officer approving.

## Limitations (stated in the API, nothing is faked)

- `notice_url` is `null` in `/sdk/config` until the privacy centre (M14) serves a notice page. `cookie_categories` is whatever M11 configures (empty today).
- Legacy import takes CSV text only. There is no file storage service yet, so "file id" is not offered. The import runs synchronously inside the approve request (about 500 rows per transaction); a worker would be better for large files.
- Staged CSV rows live AES-256-GCM encrypted inside `consent_import_batches.validation_report` (no column exists for them) and are deleted on IMPORTED/REJECTED.
- A new site-key token is bound to a subject only if `GET /sdk/config` is called with `X-Subject-Ref`; withdraw requires that binding. The subject is still self-declared by the page: this stops cross-subject mix-ups, it is not Data Principal authentication (that is the privacy centre, M14).
- No locale default is stored on notices: the earliest published locale is the fallback.
- A site-key batch of events reuses the token for up to 15 minutes (nonce makes each submission single-use; the token itself is not).
- Webhook delivery still does not exist; outbox rows wait in `outbox_events`.
- Audit-scoped auditors cannot read consent routes: the router checks `can()` without an `audit_id`. Needs a router/query convention from D1.
- The import skips a row if the subject already has a decision with an equal or later `occurred_at` (reported as `rejected_count`); check-then-insert, not locked.

## Questions for D1

1. **rbac** (own commit, "rbac: allow site keys to withdraw consent (needs D1 review)"): there is no `withdraw` action, so withdrawal is the consent module's `update`. Site keys now get `consent:create` and `consent:update`. API keys already map `update` to `consent:write`. The rbac test pins the whole site-key matrix.
2. **http** (own commit): `JsonResult.headers` (additive) for `Cache-Control` / `Vary` on `/sdk/config`.
3. Routes callable with a site key OR an API key (`/consent/events`, `/consent/withdraw`) are registered as `public` and authenticate inside with the exported resolvers and `can()` (`defineKeyRoute`). Do you want a native `site_or_api_key` mode in `defineRoute`?
4. Schema: a dedicated staging place for import rows (table or `FileObject` + storage helper) instead of the encrypted JSON in `validation_report`.
5. Should `createConsentRoutes` take the shared Redis from the app (it now requires `redis`)?

Dependency change: `ioredis` moved from devDependencies to dependencies of `@dpdp/consent` (type import + runtime client passed in).
