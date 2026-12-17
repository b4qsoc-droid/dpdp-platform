# D2: M11 cookie categories and web SDK v1 with test site

Branch `feature/consent-sdk` -> `develop`. Commits: M11 API (`ab2d029`), then SDK + test site + e2e
(`8f97bd1`), then this document.

## M11 API (`@dpdp/consent`, contract-tested against `docs/openapi.yaml`)

| Route                                           | Permission                        | Notes                                                                          |
| ----------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------ |
| `GET/POST /applications/{id}/cookie-categories` | `consent:read` / `consent:create` | cursor list by creation order; max 50 categories per application               |
| `PATCH /cookie-categories/{id}`                 | `consent:update`                  | name, description, purpose, display order. `key` and `essential` are immutable |
| `GET/POST /cookie-categories/{id}/trackers`     | `consent:read` / `consent:create` | max 200 per category; same type and pattern twice is 409                       |
| `PATCH /trackers/{id}`                          | `consent:update`                  | incl. `is_active`; `type` immutable; pattern re-validated against its type     |

Roles: CLIENT_ADMIN and PRIVACY_OFFICER (the `consent` module). Consultants and auditors are refused by
RBAC, a site key or API key is 401, another tenant's objects are 404. Every change is audited
(`cookie_category.created|updated`, `tracker.created|updated`; ids, booleans and counts only).

Rules: `key` is snake_case and unique per application (409). A non-essential category needs a `purpose_id`
whose purpose is ACTIVE and has an APPROVED version with `lawful_ground` CONSENT (400
`purpose_not_consent_based`, `purpose_retired`, `unknown_purpose`, `purpose_required`). An essential
category must have no purpose (400 `essential_category_has_purpose`). Tracker patterns: COOKIE = exact
name or one trailing `*`, `dpdp_` reserved; SCRIPT = `https://host[/path]` or `host[/path]` prefix, no
regex, query or wildcard, 512 chars max (`tracker-pattern.ts`, mirrored by the SDK's `match.ts`).

`GET /sdk/config` now returns essential categories first, then `display_order`, with **active COOKIE and
SCRIPT trackers only**.

### Contract choices to confirm (all additive; spec changed first, types regenerated)

- Only `COOKIE` and `SCRIPT` trackers are accepted. `PIXEL`, `LOCAL_STORAGE`, `OTHER` stay in the DB enum but
  nothing can enforce them, so the API refuses them rather than imply protection (and `/sdk/config` never
  serves them).
- `SdkConfig` gained `title`, `purposes[].purpose_key`, `purposes[].description`,
  `cookie_categories[].description`. The SDK needs the notice title and the purpose key (for
  `getConsent()`/`withdraw()`); the config had neither.
- No delete routes: categories and trackers are switched off with `is_active` (trackers) or left unused.

## `@dpdp/web-sdk` v1

`dist/sdk.js` (IIFE) + `dist/index.js` (ESM) + types, Vite library mode, ES2019, zero runtime dependencies,
no `eval`, no `innerHTML` (a test scans the source), no style attributes (constructed stylesheet, or a
`<style nonce>` fallback). Behaviour, install snippet, limits and CSP guidance: `packages/web-sdk/README.md`.

**Bundle size: `dist/sdk.js` 17,884 bytes, 7,091 bytes gzip** (limit 25 KB gzip, asserted by a test).

## Synthetic test site

`examples/test-site/` (README inside) + `pnpm --filter @dpdp/consent seed:test-site` (synthetic
tenant/application/verified `localhost`/purposes/published notice/categories; prints the site key; refuses a
non-local database) + `pnpm --filter @dpdp/consent dev:test-site` (site on :4010 under a **strict CSP**,
real `/api/v1` router on :4011). `apps/web` does not exist yet, so this dev server stands in for it.

## Verification (run on this branch)

- `pnpm --filter @dpdp/shared-types generate`: no diff. `pnpm lint`: clean. `pnpm typecheck`: clean.
- `pnpm test`: crypto 24, shared-types 4, **web-sdk 42**, database 36, auth 68, **consent 123** (13 new M11
  tests: happy path for both roles, purpose rules, key/pattern rules, wrong role / no session / site key /
  other tenant, pagination, config order and active-only trackers, audit actions), all pass.
- `pnpm db:verify-security`: 28/28 PASS.
- Web SDK unit tests (Vitest + happy-dom): nothing optional pre-checked; tagged scripts inert before grant,
  activated after (nonce and attributes copied); the pre-insertion guard and the MutationObserver both block
  a configured script and release it after grant; unconfigured scripts untouched; reject-all deletes only
  configured cookies (essential, `dpdp_*` and unrelated ones stay); retries reuse the same
  `Idempotency-Key`, nonce and body; 4xx not retried; 401 refreshes the token and retries with the same key
  and nonce; notice change while open re-asks; focus trap, Escape, focus restore; config text only via
  `textContent`; `javascript:` notice links dropped; no `innerHTML` in `src`; bundle size and no ES2020+
  syntax in the output.
- **Playwright `tests/e2e/sdk.spec.ts` (`pnpm test:e2e`, T06 core), 3 passed** against the real stack: before
  consent `__analyticsLoaded` is undefined and `_test_analytics` is absent (also after page code injects the
  script); Customise, tick Statistics, Save -> loaded, cookie present, marketing not; `/processing/validate`
  ALLOW / DENY(declined); reload keeps the choice without a banner; `dpdp.withdraw()` deletes the cookie and
  validate returns DENY (`CONSENT_WITHDRAWN`); reject-all and accept-all variants; no CSP violation under the
  strict policy. It skips itself when the stack is down (`DPDP_E2E=1` makes that a failure).

## Limitations (nothing is hidden)

- **Scripts that run before the SDK loads cannot be blocked.** Only tagged scripts, scripts matching a
  configured SCRIPT tracker that are added later by page code, and configured cookies are touched. Scripts
  that already executed stay in memory after a withdrawal.
- The MutationObserver cannot stop a fetch the browser already started; the pre-insertion guard
  (`src` setter and `setAttribute`) is what prevents it for the usual `el.src = …` pattern. Neither sees
  scripts inserted by the HTML parser before the SDK or `<img>` pixels.
- Cookie deletion: by name, host and parent domains (down to two labels), path `/` only. HttpOnly and
  third-party cookies are out of reach.
- No CDN or hosting for `/dpdp/v1/sdk.js` yet; locally the dev server serves it. No SRI hash is published.
- UI labels are English only (no translations written or invented). Purpose and notice text is whatever
  the notice says in its locale. `notice_url` is still `null` (M14), so the banner links nothing.
- The admin screens for M11 are not built: `apps/web` does not exist. The API is complete; there is no UI.
- The anonymous ref is pseudonymous and per browser. The API has no `ref_type` field, so the SDK marks it
  with an `anon_` prefix. `identify()` is self-declared by the page (not Data Principal authentication).
- `dpdp:consent-change`/`on('change')` fire per browser tab; other tabs learn the choice on next load.
- The seed script writes through the owner role and a fixed public site key; local Docker only.
- Only Chromium is exercised end to end (and happy-dom in unit tests). Other browsers are untested; `Secure`
  cookies on plain `http://localhost` are only set when the page is `https:` or the host is `localhost`.

## Questions for D1

1. **CORS (blocking for any real site).** `createRouter` has no CORS or `OPTIONS` handling, so a customer
   page on another origin cannot call `/sdk/config`, `/consent/events` or `/consent/withdraw`. I used a
   dev-only shim in `test-site-server.ts`. Proposal: in the router, for the three site-key routes, answer
   preflight and reflect `Origin` **only after** it resolves to a VERIFIED domain; allow headers
   `content-type, x-site-key, x-subject-ref, idempotency-key`; no credentials (the SDK sends
   `credentials: 'omit'`). Same-origin `GET` sends no `Origin`, which the resolver rejects, so CORS only
   matters for cross-origin pages. Who owns this?
2. **SDK hosting path.** Proposal: apps/web (or the CDN in front of it) serves `dist/sdk.js` at
   `/dpdp/v1/sdk.js` with `Cache-Control: public, max-age=300` (short, so a fix reaches sites quickly)
   and a published SRI hash; `/dpdp/v1/` always points at the latest 1.x. Which host (`PUBLIC_BASE_URL`?)
   and is the build part of the web image?
3. **CSP guidance for customers.** Is the policy in `packages/web-sdk/README.md` (script-src the SDK host,
   `connect-src` the API host, no style allowance needed) what we publish? Do you want a nonce-only variant?
4. **RBAC.** M11 uses `consent` create/update (so PRIVACY_OFFICER can manage it, as asked) rather than
   M07's `tenant_admin:manage` (CLIENT_ADMIN only). Confirm.
5. **ESLint.** `eslint.config.mjs`: `packages/consent/scripts/seed-test-site.ts` joins the route tests in
   the `allowTestSupport` override (it needs the owner client). Is a dedicated `seed` zone preferred?
6. **`ref_type` in the consent API** so anonymous and identified subjects can be told apart server-side.
7. Root `package.json` gained `@playwright/test` (exact) and a `test:e2e` script; `.gitignore` gained
   `examples/test-site/.seed.json`, `test-results/`, `playwright-report/`. Should e2e run in CI?
