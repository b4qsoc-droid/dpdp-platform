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
| M07 applications                  | `/applications`, domains (DNS_TXT verify; HTTP_FILE returns 501), API keys (create, rotate, revoke), site key                                         | session, `consent:manage`; keys: `tenant_admin`     |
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
`consent:write` plus `subject_ref`; (2) a site key plus a valid, unexpired `sdk_token` (binds application, tenant and origin) **and, since B5, an `X-Subject-Token`
signed by the client's own backend** with a per-application subject-signing secret (`docs/integration/subject-token.md`); (3) the verified portal session through its own route. Withdrawal works while a tenant is SUSPENDED or its subscription
lapsed (`essentialRights`); a CLOSED tenant is refused.
**Limitation:** `POST /consent/events` with DECLINED for a subject who already has GRANTED has the same effect as a withdrawal and still needs no subject token (proposal sent to qcc, not changed). The token's 10-minute maximum lifetime is a default we chose and may become configurable. (3) is the verified path.

## Follow-up (D1 review item #10): `privacy_centre` auth mode

Only the `ResolverDeps` cast was removed (`resolvePrivacyCentreContext` now takes `Pick<ResolverDeps,'hasher'>`). A `privacy_centre` mode in `defineRoute` is larger than half a day: portal-session verification would move from `packages/privacy` into `packages/auth`, the rate limit must run before the slug lookup (so `ResolverDeps` needs a `limiter`), and the test servers of five packages change. Not done; tracked here.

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

- After merging `origin/develop` (D1 PR #5 and #6) on 18 Dec: `pnpm install`, `pnpm --filter @dpdp/shared-types generate`,
  `pnpm lint`, `pnpm typecheck`, `pnpm format:check` clean. `pnpm db:deploy`, `pnpm db:drift` (exit 0, no difference),
  `pnpm db:verify-security` **45/45** PASS.
- `pnpm test` per package: crypto 24, shared-types 4, storage 8, web-sdk 42, database 105, compliance 46, auth 283,
  worker 71 (2 skipped, D1's), consent 128, privacy 55 (**766 passed**). No flake this run; no D1 test was changed.
- Playwright: D1's `pnpm e2e` 29/29 after the merge.
- Playwright SDK (`DPDP_E2E=1 npx playwright test`, test site on the real composition): **4/4**: the three original tests plus
  "a site on an unverified origin (127.0.0.1) gets no CORS headers and the SDK shows nothing".
- New consent tests: preflight of both POST routes and of `GET /sdk/config` with `X-Subject-Ref` is answered for a verified origin;
  unverified origin gets no `Access-Control-*` on preflight or call; server-key call to the same path works and gets no CORS.

## Limitations (nothing is hidden)

- **Scripts that run before the SDK loads cannot be blocked**; the MutationObserver cannot stop a fetch the browser already started;
  HttpOnly and third-party cookies are out of reach. SDK UI is English only; no CDN or published SRI hash; only Chromium is tested.
- **Screens:** delivered in the "Web UI part 1" section below (this was API only until 19-20 Dec).
- A malformed body is refused before the site key is resolved (D1's order), so such an error answer has no CORS headers and a browser
  cannot read it.
- EMAIL_OTP only (`PHONE_OTP` is 501). No document upload for identity checks (staff verify manually with a note). No `Idempotency-Key`
  on portal routes. No acknowledgement email on case creation.
- Legacy import takes CSV text only, runs synchronously and keeps staged rows encrypted in `validation_report`.
- Webhook delivery and its API are in `docs/pr/D2-M32-webhooks.md`; its screens are in the Web UI part 1 section.
- Grievance categories (NOTICE, CONSENT, RIGHTS_REQUEST, DATA_ACCURACY, SECURITY, OTHER) are a proposal for the GRC owner to confirm.
- No endpoint or screen sets `rights_response_days`, `grievance_sla_days` or the privacy contact (tenant profile, D1). The privacy centre
  cannot be published without a contact, so the e2e test seeds the profile through the database.
- Audit-scoped auditors cannot read consent routes. Support staff under a support grant cannot use the rights staff routes (`ownData` gate).
- `identify()` and the anonymous ref are self-declared by the page.

## Needs D1 review (one list)

1. **Schema migrations** `20261223095000_portal_verifications` (new table + enum `PortalPurpose`, hashes only, RLS) and
   `20261223100000_rights_grievances_support` (`rights_response_days`, `email_enc`, one-ACTIVE-nomination partial unique index,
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
    **Decided 22 Dec 2026 (product owner):** M07 applications and domains use `consent:manage`; API keys stay `tenant_admin:manage`.
12. **Privacy contact and grievance period settings.** No screen or endpoint sets `rights_response_days`, `grievance_sla_days` or the privacy
    contact (tenant profile, D1). Until it exists the screens say "no deadline set" and `POST /grievances` / the portal work only because a
    profile row exists with the default 30 days.
13. **DEPARTMENT_OWNER has no `grievances` grant**, so the Grievances screens are 403 for them. Decision: grant `grievances` with the same
    `ownData` rule as requests, or confirm that grievances are not delegated.
    **Decided 22 Dec 2026 (product owner):** not delegated; DEPARTMENT_OWNER still has no `grievances` grant.
14. **`GET /applications` needs `tenant_admin:manage` in the UI** (the API lets `read` through, key prefixes included). The developer centre,
    the application list and the import screen's application picker use it; a PRIVACY_OFFICER sees no picker. Make the API match or add a
    narrow read-only list.
    **Decided 22 Dec 2026 (product owner):** the Applications, Developer centre, Privacy centre and Webhooks screens need `consent:manage`
    (CLIENT_ADMIN and PRIVACY_OFFICER); the API key controls on the Applications screen stay CLIENT_ADMIN only.
15. **KMS key provider is a production release blocker** (RUNBOOK, "Release blockers", item 1). Requests, grievances and portal verification
    for those purposes fail in a production build until it exists. Real personal data stays blocked until then.

## Needs D3

1. Consume `privacy_request.erasure_approved` (M23). D2 writes none of D3's tables. qcc approved D3 building the worker consumer after this PR merges: **D3's follow-up PR creates the erasure task** (D2 only emits the event). `docs/events.md` lists the ids it carries: `case_id`, `case_type` (`ERASURE`), `subject_id`; no personal data.
2. Move the case state machine (`applyCaseAction`) to a shared package once D1 accepts D3's proposal.

## Web UI part 1 (20 Dec): public privacy centre and consent admin screens

Prompt 11. Uses D1's patterns (`api()`, `send()`, `@dpdp/ui`, `requireWorkspace`); no second UI kit, no new runtime dependency (vitest added as a
dev dependency of apps/web, same version as the rest of the repo).

### Commits

1. `webhooks: block IPv4-compatible ::/96`: `['::', 96]` replaces `::/128` and `::1/128` (both are inside it); tests for `::127.0.0.1`, `::a00:1`.
2. `consent: GET /notices`: **new endpoint** (OpenAPI first, types regenerated, contract and route test). There was no way to list notices
   and their versions, which the notice screens need. Permission `read notices`; version summaries only, no content.
3. `web: public privacy centre` (Part A) with the notice renderer, the strings module and the lint rule.
4. `web: consent and privacy admin screens` (Part B).
5. `worker: point case and webhook notifications at the real pages (needs D1 review)`.

### Part A: `/p/[slug]` (no staff session)

| Page                     | What it does                                                                                                                                                                                                                                                     |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/p/[slug]`              | Display name, privacy contact, published notices, links to consent, request and grievance. Server-rendered from `GET /public/privacy-centres/{slug}`. Unknown and unpublished slugs, and unknown notice ids, render the same 404 (`app/p/not-found.tsx`).        |
| `/p/[slug]/notices/[id]` | The SDK's `notice_url`. Stored structured content rendered by `components/notice-body.tsx` with React elements only; links only if `https://` or a single-slash path.                                                                                            |
| `/p/[slug]/verify`       | Email code. Same message for every address. Shows when the code expires and how many of the 5 attempts this page has used. No phone option (PHONE_OTP is 501).                                                                                                   |
| `/p/[slug]/me?tab=`      | My consents (withdraw, two-step confirmation, receipt reference), my requests (create, list, status, staff responses shown only here), my nominee (create via a NOMINATION request, revoke), my grievances (create, list, due date). Writes send `X-CSRF-Token`. |

- **One verification per purpose.** The API ties a portal session to one purpose (`manage_consent`, `privacy_request`, `grievance`), so each tab
  asks for its own email check; a second verification replaces the first cookie. The screens say so instead of hiding it.
- The portal cookie is HttpOnly and scoped to `/api/v1/public/privacy-centres/{slug}`, so the pages under `/p/...` cannot read it; the
  `/me` tabs therefore load in the browser. The CSRF token the server returns is kept in `sessionStorage` for that tab only.
- Branding: two allow-listed colours, re-validated (`^#[0-9a-fA-F]{6}$`) and written into a `<style nonce>` element (the CSP forbids inline
  style attributes). **A logo is not shown**: the platform has no public address for stored files in Phase 1.
- All strings are in `apps/web/src/lib/portal-strings.ts` (English only). Multi-language is M35 (D1).
- Accessibility: labels on every field, skip link, `aria-current`, `aria-live` for the code status, errors as `role="alert"`, keyboard-only
  confirmation (no browser dialogs). Checked at 360 px (no horizontal scroll, asserted in the e2e test). **Not** audited with a screen reader.

### Part B: staff screens

Navigation entries appear per role (`roleMay`, cosmetic; each page also asks the API): Applications, Developer centre, Privacy centre and
Webhooks need `consent:manage` (CLIENT_ADMIN and PRIVACY_OFFICER since 22 Dec 2026; before that `tenant_admin:manage`); Purposes `consent:read`; Notices `notices:read`; Requests `privacy_requests:read`; Grievances `grievances:read`.

| Screen                                                 | Notes                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/consent/applications`                                | Create, install snippet with the site key, domains (token and DNS TXT record shown once with copy; HTTP_FILE is not offered and says so), API keys (scope checkboxes, secret shown once, rotate and revoke with confirmation).                                                                        |
| `/consent/purposes`                                    | Data elements, create purpose, new version (prefilled), submit, approve (button replaced by a note for the creator; the server refuses the creator too, asserted), retire (the server's 409 reason is shown).                                                                                         |
| `/consent/notices`                                     | List, create, structured editor (sections with heading, paragraphs and links; purposes from APPROVED versions, optional or required, order) with a live preview that uses the same renderer as Part A; approve, publish; read-only version page with the content hash (SUPERSEDED versions included). |
| `/privacy/centre`                                      | Slug, display name, two colours, publish and unpublish. The server's 400/409 reasons are shown as returned.                                                                                                                                                                                           |
| `/consent/webhooks` (+ `/[id]`)                        | List, create (event checkboxes, secret once), rotate, disable and enable, send test, delivery log with redeliver.                                                                                                                                                                                     |
| `/privacy/requests`, `/privacy/grievances` (+ `/[id]`) | Queue with status, type and overdue filters (plain GET form), detail with decrypted fields only where the API returns them, the actions allowed in the current state, history timeline, messages.                                                                                                     |

Every screen has loading (`loading.tsx`), error (`error.tsx`), empty and 403/404 states; destructive actions ask twice; no figures are invented.
Server-side permission is the source of truth: hidden buttons are only cosmetic, and the e2e tests send forged writes.

### Tests

- `apps/web/e2e/consent-privacy.spec.ts` (12 tests): (a) admin creates an application, purpose (a second user approves, the creator is refused),
  notice, publishes it and the privacy centre; (b) Data Principal reads the centre and notice, verifies by emailed code (Mailpit), withdraws
  consent, raises two requests, a nomination (and revokes it) and a grievance; (c) staff assign, work, respond and close, and the principal
  sees the response on `/me`; (d) a PRIVACY_OFFICER sees no API key, webhook or privacy-centre screen (and gets 403 from the API), a
  DEPARTMENT_OWNER sees only the request assigned to them and cannot open another or any grievance.
- `apps/web/test` (vitest, 8 tests): the notice renderer (a `<script>` string renders as text; only safe link targets are linked), the strings
  module (non-empty, no markup, every status and type named) and a scan that fails on `dangerouslySetInnerHTML` or `.innerHTML =`.
- ESLint `no-restricted-syntax` forbids `dangerouslySetInnerHTML` and `innerHTML` in `apps/web/src`.
- `packages/consent`: route test for `GET /notices`.

### Results (20 Dec)

See the table in the hand-over message; numbers are repeated here: lint, typecheck and format clean; unit tests per package as listed in the
verification section plus web 8; `pnpm e2e` **41/41** (D1's 29 + 12); screenshots `docs/screenshots/24-*.png` to `35-*.png`
(`pnpm --filter @dpdp/web e2e:screenshots`).

### Limitations and findings

- **Webhook creation is not clicked through in a test.** The server refuses any address that does not resolve to a public host, so a test
  would need the internet. The e2e test proves the screen loads and shows the server's refusal for `https://127.0.0.1`; the API tests
  cover creation. The delivery-log screen is therefore verified by typecheck and the API contract, not by a browser test.
- **Production build refuses the local master key.** `LocalKeyProvider.fromEnv` throws `KeyConfigError` when `NODE_ENV=production`, so
  every route that encrypts (rights requests, grievances, and verification for those purposes) fails in a production build until the KMS
  adapter exists. The e2e server sets `ALLOW_LOCAL_MASTER_KEY=true` (test environment only, `e2e/env.ts`). D1's 29 tests never reach those
  routes, so this was not visible before. **Needs D1: KMS adapter, or an explicit decision for staging.**
- **Verification attempts left** now come from the API (21 Dec): `attempts_remaining` and `expires_at` on the start response, and on every
  wrong-code 401 (see the 21 Dec section).
- **No screen sets the privacy contact or the grievance period** (tenant profile, D1); publishing the centre needs the contact (`privacy_contact_required`).
- **Applications list is readable by PRIVACY_OFFICER at the API** (`tenant_admin:read`), including key prefixes. The screen requires `manage`
  so that role sees no API key screen, as the brief asks; the data itself is not secret (no key material). Worth a decision: make the API match.
  **Decided 22 Dec 2026 (product owner):** the screen needs `consent:manage`, so a PRIVACY_OFFICER opens it and sees the keys' metadata; only
  CLIENT_ADMIN gets the create, rotate and revoke controls (the API refuses them to the officer).
- **DEPARTMENT_OWNER has no `grievances` grant**, so the Grievances screen is 403 for them (the brief says "assigned requests/grievances").
  Needs a decision from D1/GRC (grant `grievances` with the same `ownData` rule as requests?).
  **Decided 22 Dec 2026 (product owner):** no grant; unchanged.
- Manual intake of rights requests and grievances now has screens (`/privacy/requests/new`, `/privacy/grievances/new`). No bulk actions or export (Part C).
- Rights request and grievance actions offered per status mirror `case-machine.ts` by hand (`components/consent/case-view.tsx`). The API still
  decides; if the machine changes, this table must change with it.
- A notice cannot be edited in place (by design: a new version). A draft that is wrong is left as a draft; there is no "discard draft" API.
- The domain verification token cannot be shown again (only its hash is stored): a lost token means adding the domain again.
- The install snippet shows `<sdk-host>` as a placeholder: the platform does not host the SDK file in Phase 1.

### Needs D1 review

1. `worker/src/templates.ts` links (commit 5). 2. `eslint.config.mjs` rule. 3. `apps/web/package.json` (vitest, `test` script),
   `tsconfig.json` includes. 4. `client-api.ts` `send()` gained an optional headers argument (used for `X-CSRF-Token`). 5. `e2e/env.ts`
   `ALLOW_LOCAL_MASTER_KEY` and `e2e/helpers.ts` `waitForPortalCode`; `playwright.config.ts` adds the spec to the screenshots project.
2. App shell navigation. 7. The KMS point above.

## 21 Dec: B5 follow-ups, merge of develop, consent ledger lookup (D2)

### Anonymous versus identified withdrawal (qcc decision, 21 Dec)

- 5f6fff2 required `X-Subject-Token` for every site-key withdrawal, so an anonymous visitor could not withdraw from the banner at all.
  Now it depends on the **subject ref**: exactly `anon_` + 32 lower-case hex (the SDK's own 128-bit cookie id) withdraws, or declines a
  purpose it granted, with an `sdk_token` bound to that subject (`X-Subject-Ref` on `GET /sdk/config`). Any other ref needs the signed
  `X-Subject-Token`; a decline over a grant without it is `401 subject_token_required` and writes no row. A first decline needs no token.
  A token that is sent is always verified.
- The `anon_` prefix is reserved: any other `anon_...` ref is `422 reserved_subject_ref` from a site key (and `identify()`); API keys
  may not use the prefix at all; a legacy import row with it fails with row code `RESERVED_SUBJECT_REF`.
- SDK: un-ticking a granted purpose in the banner or panel is sent through `withdraw()` (its own receipt). New `subjectToken` option,
  `dpdp.setSubjectToken(fn)` and queue command `setSubjectToken`, so a script-tag install can give the banner a token source. Without one an
  identified visitor sees "please sign in" and nothing is recorded (the page still blocks the purpose). A retry after that still withdraws.
- Found by the browser test, not the unit tests: the SDK did not send `subject_ref` in the anonymous withdraw body.
- Tests: consent 133 -> 139 (anonymous withdraw/decline, mismatched or unbound sdk_token, identified decline with no token, a bad token and
  a good one, replay, reserved prefix on every path), SDK 44 -> 49, two new browser tests in `tests/e2e/sdk.spec.ts`, one T03 gate case.
- `docs/integration/subject-token.md` says the token is a standard JWS HS256 compact token (any JWT library may sign it; the server accepts only
  `alg` = `HS256`) and that 10 minutes is a default. The openapi descriptions are updated.

### Consent ledger (Part C, first part)

- `POST /consent/subjects/lookup` (hash of a client reference -> subject id; 404 when unknown, and the same 404 for another workspace's subject)
  and `GET /consent/subjects/{subject_id}/chain` (runs `app_verify_consent_chain` as the caller, so RLS applies; `ok`, `checked`,
  `first_bad_seq`). Screen `/consent/ledger` with the lookup, the events and a "Verify chain" button. Both operations are in the T02/T03
  sweeps (`route-cases.ts`). Test: "ledger: lookup by reference finds the subject, and the chain check detects a tampered event" (tampers
  with an event as the database owner would, sees `ok: false` at the right `seq`, restores it) and a browser test.
- Limitation: lookup takes `ref_type` (default `CLIENT_REF`) but the screen only searches `CLIENT_REF`.

### Portal verification (prompt 12, Part 0)

- Start response now has `expires_at` and `attempts_remaining`; a wrong code is `401 verification_failed` with `attempts_remaining` and
  `expires_at` as extra top-level fields; every other refusal is the same bare 401. The page shows the real numbers.
  Needs D1: `client-api.ts` `send()` now also returns the parsed body (`raw`) so the page can read those fields.

### Merge of develop (D3 #8 and D1 #13 were merged)

- 17 files conflicted; resolved as unions. One `extraRoutes` (function form) in `packages/auth/src/server.ts`; `composeRoutes()` in
  `apps/web/src/lib/compose-routes.ts` now includes governance next to consent, privacy and webhooks (new `storage` seam, S3 by default).
  D3's cases are in `apps/web/test/release-gates/route-cases.ts` and its T02 seeding in `t02-isolation.test.ts` (D3's own `purpose` row is
  replaced by D2's, which D3's RoPA now uses). B1 done: `LawfulGround`/`LegitimateUseClause` come from one place, `CaseEvent` is now
  `PrivacyCaseEvent`.
- Migration `20261223090000_rights_grievances_support` was renamed to `20261223100000_...` because D1's
  `20261223090000_control_separation_of_duties` has the same timestamp. Nobody but D2's own dev database had applied it. Fresh
  `db:deploy`, `db:drift` ("No difference detected") and `db:verify-security` (**51/51**) pass.
- **develop itself is red** (not caused by this branch): D1's trigger "a control is verified only through review" (migration
  `20261223090000`) refuses `seedVerifiedControl` in `packages/governance/test/support/fixtures.ts`, so 3 tests in
  `packages/governance/test/evidence.test.ts` fail on `origin/develop` too. Needs D1 and D3.

### Other

- `.gitattributes` already has `* text=auto eol=lf`; the CRLF files that `pnpm format:check` lists on Windows come from `core.autocrlf=true`
  checkouts. No repository change is needed (`git config core.autocrlf input`, then `git add --renormalize .` locally).
- `docs/RELEASE_GATES.md`: T11.6 is now PARTIAL (API keys and subject-signing secrets have routes and tests; there is still no route to rotate or
  disable a site key). New pointer section for T04 to T07, whose table is `docs/release/D2-acceptance.md` (needs D1 review).

### Screens added on 22 Dec (prompt 20)

- **Manual intake** `/privacy/requests/new` (existing `POST /privacy-requests`) and `/privacy/grievances/new` with the **new** `POST /grievances` (OpenAPI
  first, route-gate case added, tests: happy path, 400/401/403). Grievances keep no name or phone column, so only an optional email is stored
  (encrypted). Identity verification of a logged request is the existing "Verify identity" action on its detail page.
- **Legacy import** `/consent/imports` and `/consent/imports/[id]`: CSV text or a file read in the browser, validation report (row number and code only),
  approval by a different CLIENT_ADMIN, status timeline from the batch timestamps. There is **no list endpoint**, so earlier imports are reached only by
  the link given after an upload.
- **Cookie categories and trackers** `/consent/applications/[id]/cookies`: create/edit categories (key and essential flag fixed), COOKIE/SCRIPT trackers
  with pattern help, active toggle (trackers cannot be edited, only switched off, created again), read-only preview of the `cookie_categories` part of
  `/sdk/config` built from saved settings.
- **Developer centre** `/consent/developers`: per-application install snippet, subject-signing steps, `/processing/validate` example, links to webhooks and
  the API key list, SDK notes as static text. The guides are named by repository path (they are not served by the app). No secrets.
- **Portal session stays per purpose (decision, not an omission).** Only `privacy_request` and `grievance` verifications keep the address, encrypted,
  because the case must be answerable; a `manage_consent` verification deliberately keeps only hashes. One session covering all three would force every
  consent-management visit to store the address. The checks (CSRF, 30 minutes, per-purpose) are unchanged; a visitor who wants a request after managing consent
  verifies once more. `verify/complete` returns `attempts_remaining` and `expires_at` on the start response and on every wrong-code 401.
- **Cut:** nothing from the list. Not done, recorded as GAP or limitation in `docs/release/D2-acceptance.md`: staff intake of nominee documents, trackers cannot be edited.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
