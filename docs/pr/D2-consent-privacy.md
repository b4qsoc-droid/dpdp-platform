# D2: consent, SDK, privacy centre, rights requests and grievances (M07 to M11, M14 to M16)

Branch `feature/consent-sdk` -> `develop`. One PR for everything D2 has built. `develop` (D1's PR #4: apps/web,
SDK CORS, compliance engine) is merged in (`05a722f`), not rebased. Conflicts in `docs/openapi.yaml`,
`docs/events.md`, `apps/worker/src/templates.ts`, `openapi.ts` and `pnpm-lock.yaml` were resolved by keeping both sides
(generated files and the lockfile regenerated, never hand-edited; D1's `planned` stubs for `/applications`, `/purposes`
and `/notices/{id}/publish` were dropped because D2 implements them).

This file replaces `D2-consent-sdk.md`, `D2-M14-privacy-centre.md` and `D2-M15-M16-rights-grievances.md`, which stay in
the history as the per-step notes.

## What is delivered

| Area                              | Routes / artefacts                                                                                                                                    | Auth                                                |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| M07 applications                  | `/applications`, domains (DNS_TXT verify; HTTP_FILE returns 501), API keys (create, rotate, revoke), site key                                         | session, `tenant_admin:manage` (CLIENT_ADMIN)       |
| M08 purposes                      | `/data-elements`, `/purposes`, versions, submit/approve (maker-checker), retire                                                                       | session, `consent` module                           |
| M09 notices                       | `/notices`, versions, approve, publish (immutable once published)                                                                                     | session, `consent` module                           |
| M10 consent                       | `GET /sdk/config`, `POST /consent/events`, `POST /consent/withdraw`, `POST /processing/validate`, legacy CSV import, ledger read routes               | site key or API key, session                        |
| M11 cookies                       | cookie categories and trackers; `/sdk/config` serves categories and active COOKIE/SCRIPT trackers                                                     | session, `consent` module                           |
| `@dpdp/web-sdk` v1                | `dist/sdk.js` (IIFE) + ESM, about 17.9 KB (7.1 KB gzip, limit 25 KB), no `eval`/`innerHTML`; README with install snippet, limits, CSP guidance        | site key                                            |
| M14 privacy centre                | `/privacy-centre`, publish/unpublish, public centre and notice pages, email-OTP verification, portal consent list and withdraw                        | session (admin) / public + portal cookie            |
| M15 rights requests               | portal intake (ACCESS, CORRECTION, COMPLETION, UPDATING, ERASURE, NOMINATION), staff list/detail/`PATCH` actions, one ACTIVE nomination per principal | portal session + CSRF / session, `privacy_requests` |
| M16 grievances                    | portal intake, staff list/detail/`PATCH` (assign, start, resolve, escalate, close, reopen)                                                            | portal session + CSRF / session, `grievances`       |
| Worker                            | `apps/worker/src/case-deadlines.ts`: hourly 7-day and 1-day reminders, overdue grievance escalation, overdue request flag                             | job                                                 |
| Test site + Playwright (T06 core) | `examples/test-site`, `seed:test-site`, `dev:test-site`, `tests/e2e/sdk.spec.ts`                                                                      | -                                                   |

All routes are contract-tested against `docs/openapi.yaml`. Every change is audited with ids, enums and counts only.
Other tenants' objects are 404. Personal data columns use `EnvelopeCipher` with `<tenantId>:<table>.<column>`.

## Integration with develop (this push)

1. **Mounted in apps/web.** `@dpdp/consent` and `@dpdp/privacy` depend on `@dpdp/auth`, so `createAuthServer` cannot
   import them. It gained an `extraRoutes({ env, mailer, hasher, redis })` hook; `apps/web/src/lib/server.ts` passes
   `createConsentRoutes` and `createPrivacyRoutes`, sharing the server's Redis, mailer and hasher. `apps/web` got the two
   workspace dependencies and `transpilePackages` entries.
2. **SDK routes are real `site_key` routes.** `POST /consent/events` and `POST /consent/withdraw` used to be `public` routes
   that authenticated inside (`defineKeyRoute`), so D1's CORS (which only covers `auth: 'site_key'`) skipped them.
   `defineKeyRoute` now returns **two** `RouteDefinition`s with the same method, path and handler: a `site_key` one (SDK, gets
   CORS and the verified-Origin rule) and an `api_key` one (server callers, unchanged, no CORS).
   - The router could not serve one method+path under two auth modes (first match won). **Router change, 4 lines
     (`packages/auth/src/http.ts`):** it collects all matches for method+path and picks the `site_key` one when the request has
     `X-Site-Key`, otherwise the first other one. There is no new auth mode; routes with a single definition behave as before.
     I chose this over a second path for server callers because moving `/consent/events` would break existing server-key
     integrations. OpenAPI keeps one operation with `security: [siteKey, apiKey]`.
   - Withdrawal: the router-level permission of the site-key variant is `create consent` + `essentialRights` (what site keys hold);
     `canWithdrawConsent` in the handler stays the real gate (token bound to the subject, same application, tenant, origin).
     The API-key variant is `update consent` + `essentialRights`.
   - Both credentials in one request is still `400 ambiguous_credentials`.
3. **`X-Subject-Ref`** added to `SDK_ALLOWED_HEADERS` in `packages/auth/src/cors.ts`. The rule "Origin must be a VERIFIED domain of
   the application named by the site key" is untouched.
4. **Dev CORS shim deleted** from `test-site-server.ts`. The test site's API now is `createAuthServer({ extraRoutes })` (the
   apps/web composition, minus the privacy routes the SDK does not need), so Playwright exercises D1's CORS.
5. **Notification links.** D1's `template-links.test.ts` requires every template path to be a page apps/web serves. D2's case
   templates pointed at `/privacy/grievances`, `/privacy/requests` and `/p`, which do not exist, so they now point at `/workspace`
   (comment in the file) until the privacy screens exist. The Data Principal link still comes from the stored payload.

## Withdrawal authorisation

Site keys hold only `notices:read` and `consent:create`. `POST /consent/withdraw` accepts exactly: (1) an API key with
`consent:write` plus `subject_ref`; (2) a site key plus a valid, unexpired `sdk_token` bound to the subject, application, tenant
and origin; (3) the verified portal session through its own route. Withdrawal works while a tenant is SUSPENDED or its subscription
lapsed (`essentialRights`); a CLOSED tenant is refused.
**Limitation:** with (2) the page declares the subject. It prevents mix-ups, it does not prove identity. (3) is the verified path.

## Identity check (M14), due dates and state machine (M15, M16)

- OTP: 6 digits from `crypto.randomInt`, stored only as a keyed HMAC of `code:verification id`, 10 min expiry, 5 attempts counted
  atomically, single use, constant-time compare. No email or code is stored, audited or logged (log-capture test).
- Portal session: signed token, 30 min `dpdp_portal` cookie (HttpOnly, Secure, SameSite=Strict, path scoped to the slug) plus a CSRF
  token. A token for tenant A fails on tenant B's slug and opens no admin, consent or API route.
- Subject convention: the portal looks consent up under `CLIENT_REF` and `EMAIL` subjects hashed from the **normalised email**. A
  client backend must send the normalised email as `subject_ref` for the portal to find that person's consent.
- Rights requests: `applyCaseAction` (`packages/privacy/src/case-machine.ts`), RECEIVED -> IDENTITY_PENDING -> VERIFIED -> ASSIGNED ->
  IN_PROGRESS -> APPROVED_ACTION | REASONED_REFUSAL -> RESPONSE -> CLOSED; refusal reason >= 20 chars; invalid moves are 409. Every
  transition writes an event row, an audit event and an outbox event. ERASURE `approve_action` also emits
  `privacy_request.erasure_approved`; **no D3 table is written.**
- No statutory period is hard-coded: `due_at = received_at + tenant_profiles.rights_response_days` (nullable, no default; unset means
  `due_at` null and an "SLA not configured" flag). Grievances use `grievance_sla_days` (DB check 1 to 90).

## Verification (run on this branch after the merge)

- `pnpm install --frozen-lockfile`, `pnpm --filter @dpdp/shared-types generate` (no diff), `pnpm lint`, `pnpm typecheck`, `pnpm format:check`
  clean. `pnpm db:deploy`, `prisma migrate diff --exit-code` no difference, `pnpm db:verify-security` **43/43** PASS.
- `pnpm test` per package: crypto 24, shared-types 4, web-sdk 42, database 105, compliance 34, worker 35, consent 128, privacy 55,
  auth 253. **Auth was not clean on the full run:** `super-admin.test.ts` "activating revives an expired tenant" failed once
  (500 vs 200, the known plan-code flake); re-running that file alone passed 38/38. No D1 test was changed.
- Playwright SDK (`DPDP_E2E=1 npx playwright test`, test site on the real composition): **4/4**: the three original tests plus
  "a site on an unverified origin (127.0.0.1) gets no CORS headers and the SDK shows nothing".
- New consent tests: preflight of both POST routes and of `GET /sdk/config` with `X-Subject-Ref` is answered for a verified origin;
  unverified origin gets no `Access-Control-*` on preflight or call; server-key call to the same path works and gets no CORS.

## Limitations (nothing is hidden)

- **Scripts that run before the SDK loads cannot be blocked**; the MutationObserver cannot stop a fetch the browser already started;
  HttpOnly and third-party cookies are out of reach. SDK UI is English only; no CDN or published SRI hash; only Chromium is tested.
- **No D2 screens.** M07 to M11 and M14 to M16 are API only. `notice_url` in `/sdk/config` points at `/p/{slug}/notices/...`, a page that
  does not exist yet. Case notification emails therefore link to `/workspace`.
- A malformed body is refused before the site key is resolved (D1's order), so such an error answer has no CORS headers and a browser
  cannot read it.
- EMAIL_OTP only (`PHONE_OTP` is 501). No document upload for identity checks (staff verify manually with a note). No `Idempotency-Key`
  on portal routes. No acknowledgement email on case creation.
- Legacy import takes CSV text only, runs synchronously and keeps staged rows encrypted in `validation_report`.
- Webhook delivery does not exist yet (M32 is next); outbox rows are relayed but no endpoint receives them.
- Grievance categories (NOTICE, CONSENT, RIGHTS_REQUEST, DATA_ACCURACY, SECURITY, OTHER) are a proposal for the GRC owner to confirm.
- No endpoint sets `rights_response_days` or `grievance_sla_days`.
- Audit-scoped auditors cannot read consent routes. Support staff under a support grant cannot use the rights staff routes (`ownData` gate).
- `identify()` and the anonymous ref are self-declared by the page.

## Needs D1 review (one list)

1. **Schema migrations** `20261222090000_portal_verifications` (new table + enum `PortalPurpose`, hashes only, RLS) and
   `20261223090000_rights_grievances_support` (`rights_response_days`, `email_enc`, one-ACTIVE-nomination partial unique index,
   `app_case_due_candidates`). Prefer a nullable `identity_verifications.request_id` over the new table?
2. **Worker job** `apps/worker/src/case-deadlines.ts` (+ `@dpdp/crypto` in the worker, `CASE_DEADLINE_CRON`, `PUBLIC_BASE_URL`), and the
   template path change above.
3. **Server mounting**: the `extraRoutes` hook in `createAuthServer` and apps/web wiring. Alternative: a registry in a package both can
   import.
4. **CORS / router mode**: the credential-aware pick between two definitions of one method+path (above), the `x-subject-ref` header, and
   the site-key variant's `create consent` permission for withdrawal. Native `site_or_api_key` mode instead?
5. **Auth exports**: `parsePage`, `toPage`, `PageRequest`, the privacy-centre resolver (`ContextSource` gained `privacy_centre`;
   `resolvePrivacyCentreSlug`, `resolvePrivacyCentreContext`), `resolveSiteKeyContext`, `resolveApiKeyContext`. Native `privacy_centre`
   auth mode wanted?
6. **ESLint overrides**: route tests, `seed-test-site.ts` and `packages/privacy/test/**` use the owner client; `@dpdp/consent` is a dev
   dependency of `@dpdp/privacy` for tests only.
7. **Tenant-profile settings endpoint** to set `rights_response_days` and `grievance_sla_days` (tenant profile is D1's).
8. **`portal_verifications` purge**: suggest the retention worker, rows older than 1 day.
9. **Migration naming.** D1's names run to `20261220...`, D2's to `20261223...`, both future-dated, so a later migration with an
   earlier timestamp would sort before one already applied and break `migrate deploy` order. Proposal: a new migration's timestamp must
   be greater than the highest one in the folder (use max + 1 minute), checked by a small CI script. Agree on one rule with Yash.
10. **Flaky auth tests** (D1-owned, pass in isolation): `super-admin.test.ts` "activating revives an expired tenant" (500 vs 200) failed
    once on this branch; the audit saw `onboarding.test.ts` "two users create two workspaces..." fail once. If they persist after D1's
    PR 5, the exact names above are the evidence.
11. Other open items: shared Redis injection, SDK hosting path and SRI, CSP guidance in `packages/web-sdk/README.md`, the Applications RBAC
    module (M07 `tenant_admin:manage`, M08/M09/M11 `consent`), `ref_type` in the consent API, import staging storage, e2e in CI.

## Needs D3

1. Consume `privacy_request.erasure_approved` (M23). D2 writes none of D3's tables.
2. Move the case state machine (`applyCaseAction`) to a shared package once D1 accepts D3's proposal.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
