# D2: consent module (contract, M07 to M11) and web SDK v1

Branch `feature/consent-sdk` -> `develop`. Covers D2 prompts 2 to 5: contract pass, M07 applications and
keys, M08 purposes, M09 notices, M10 consent ledger, M11 cookie categories, `@dpdp/web-sdk` v1 and the
synthetic test site. `develop` (D1's M01, M02, M03) is merged in (`b3474a4`), not rebased.

## What is delivered

| Area                | Routes / artefacts                                                                                                                                              | Auth                                                        |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Contract (prompt 2) | consent v2 schemas, hashed idempotency keys, `DECLINED`, webhooks and grievance contract in `docs/openapi.yaml`, `docs/events.md`                               | -                                                           |
| M07 applications    | `/applications`, domains (DNS_TXT verify; HTTP_FILE returns 501), API keys (create, rotate, revoke), site key                                                   | session, `consent:manage`; API keys `tenant_admin:manage`   |
| M08 purposes        | `/data-elements`, `/purposes`, versions, submit/approve (maker-checker), retire                                                                                 | session, `consent` module                                   |
| M09 notices         | `/notices`, versions, approve, publish (immutable once published)                                                                                               | session, `consent` module                                   |
| M10 consent         | `GET /sdk/config`, `POST /consent/events`, `POST /consent/withdraw`, `POST /processing/validate`, legacy CSV import, ledger read routes                         | site key or API key (see Withdrawal authorisation), session |
| M11 cookies         | `/applications/{id}/cookie-categories`, `/cookie-categories/{id}/trackers`, `PATCH` for both; `/sdk/config` serves categories and active COOKIE/SCRIPT trackers | session, `consent` module                                   |
| `@dpdp/web-sdk` v1  | `dist/sdk.js` (IIFE) + ESM, 17,884 bytes (7,091 gzip, limit 25 KB), no `eval`/`innerHTML`; README has install snippet, limits and CSP guidance                  | site key                                                    |
| Test site + e2e     | `examples/test-site`, `pnpm --filter @dpdp/consent seed:test-site` / `dev:test-site`, Playwright `tests/e2e/sdk.spec.ts` (T06 core)                             | -                                                           |

All routes are contract-tested against `docs/openapi.yaml`. Every change is audited with ids, enums and
counts only. Other tenants' objects are 404.

## Withdrawal authorisation (replaces 7736cb4)

D1 rejected giving site keys `consent:update` for the whole consent module. Now:

- `rbac.ts`: site keys again get **only** `notices:read` and `consent:create`. The rbac test pins the whole
  site-key matrix (every module x action) and the tenant-status behaviour.
- `POST /consent/withdraw` authorises inside the handler through `canWithdrawConsent`
  (`packages/consent/src/withdraw-auth.ts`), not through a module grant. It accepts exactly:
  1. **API key** with `consent:write` plus `subject_ref`;
  2. **site key** plus a valid, unexpired `sdk_token` that is bound to the subject (subject hash from
     `X-Subject-Ref` on `/sdk/config`), same application, tenant and origin, and a body `subject_ref` (if
     any) that matches the token;
  3. the **M14 verified portal session**, which has its own route
     (`POST /public/privacy-centres/{slug}/me/consents/{purposeId}/withdraw`) because a cookie session
     is not a key credential. `/consent/withdraw` itself never accepts cookies.
     Anything else is 401 (no or expired token) or 403 (other app, tenant, origin or subject; unbound token).
- Tenant status and entitlement still apply through `can(..., { essentialRights: true })` (D1's rule):
  withdrawal works while a tenant is SUSPENDED or its subscription has lapsed; a CLOSED tenant is refused.
  New consent capture on a suspended tenant is 403 `tenant_suspended`.
- Tests (`consent.test.ts`): site key without token, expired token, token for another application / tenant /
  origin, token for another subject, and a site key calling other consent or admin routes are all refused and
  nothing is withdrawn; suspended tenant: withdraw 201, capture 403.
- **Limitation:** with (2) the page declares the subject. It prevents mix-ups between users but does not prove
  identity. (3) is the verified path.

## Verification (run on this branch after the merge)

- `pnpm --filter @dpdp/shared-types generate` no diff, `pnpm lint`, `pnpm typecheck`, `pnpm format:check` clean.
- `pnpm db:deploy`, `prisma migrate diff --exit-code` no difference, `pnpm db:verify-security` 34/34 PASS.
- `pnpm test`: crypto 24, shared-types 4, web-sdk 42, database 78, auth 185, consent 125.
- Playwright SDK test (`DPDP_E2E=1 pnpm test:e2e`, real stack): 3 passed, including withdraw through the
  SDK (site key + subject-bound token) flipping `/processing/validate` to DENY.

## Limitations (nothing is hidden)

- **Scripts that run before the SDK loads cannot be blocked**; the MutationObserver cannot stop a fetch the
  browser already started; HttpOnly and third-party cookies are out of reach. Details in the SDK README.
- No UI: `apps/web` does not exist yet. The API is complete; M07 to M11 have no screens.
- Legacy import takes CSV text only, runs synchronously in the approve request, and keeps staged rows
  encrypted inside `validation_report`.
- Webhook delivery does not exist; outbox rows wait in `outbox_events`.
- Audit-scoped auditors cannot read consent routes (router checks `can()` without an `audit_id`).
- SDK UI labels are English only. No CDN, no SRI hash published yet. Only Chromium is exercised end to end.
- `identify()` and the anonymous ref are self-declared by the page (not Data Principal authentication).
- `notice_url` is `null` in `/sdk/config` until M14 publishes a privacy centre.

## Items for D1 review (all together)

1. **Route-level withdraw authorisation** (above, replaces 7736cb4; `rbac.ts` change reverted).
2. **`http.ts` response headers**: D1 approved 55adebb (`JsonResult.headers`); merged with D1's `extraHeaders`
   in `json()` into one parameter.
3. **`@dpdp/auth` index exports**: `parsePage`, `toPage`, `PageRequest` (cursor pagination for D2 list routes).
4. **Contract test**: D2-owned routes are skipped by the auth contract test; the consent package has its own
   contract test against the same spec.
5. **ESLint overrides**: route tests and `seed-test-site.ts` use the owner client (`allowTestSupport`).
   Is a dedicated seed zone preferred?
6. **CORS**: no CORS or `OPTIONS` handling in `createRouter`; a dev-only shim lives in `test-site-server.ts`.
   Proposal: D1 adds CORS for the SDK routes from each application's verified domains (after M33); reflect
   `Origin` only after it resolves to a VERIFIED domain; allow `content-type, x-site-key, x-subject-ref,
idempotency-key`; no credentials. Keep the shim until then.
7. **`defineRoute` `site_or_api_key` mode**: `/consent/events` and `/consent/withdraw` are registered `public`
   and authenticate inside (`defineKeyRoute`, now with `authorizeInHandler` for withdraw). A native mode would
   remove that.
8. **Import staging storage**: a table or `FileObject` + storage helper instead of encrypted JSON in
   `validation_report`.
9. **Shared Redis**: `createConsentRoutes` requires `redis`; should the app inject its shared instance?
10. **SDK hosting path**: serve `dist/sdk.js` at `/dpdp/v1/sdk.js`, `Cache-Control: public, max-age=300`,
    published SRI hash; which host (`PUBLIC_BASE_URL`?), and is the build part of the web image?
11. **CSP guidance** in `packages/web-sdk/README.md` (script-src the SDK host, connect-src the API host, no style
    allowance): is it what we publish? Nonce-only variant wanted?
12. **Applications RBAC module**: M07 uses `tenant_admin:manage` (CLIENT_ADMIN only); M08, M09, M11 use the
    `consent` module so PRIVACY_OFFICER can manage them. Confirm.
    **Decided 22 Dec 2026 (product owner):** applications, domains and subject-signing secrets use `consent:manage`; API keys stay
    `tenant_admin:manage` (CLIENT_ADMIN only).
13. **`ref_type` in the consent API** so anonymous and identified subjects can be told apart server side.
14. Root `package.json` gained `@playwright/test` and `test:e2e`; `.gitignore` gained `examples/test-site/.seed.json`,
    `test-results/`, `playwright-report/`. Should e2e run in CI?
15. Test support: `createConsentTestServer` now passes D1's `RouteDeps` and exposes `routes`.
