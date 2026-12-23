# D2: privacy contact / response period settings, and the SDK served from the app

Branch `fix/d2-settings-sdk` -> `develop` (separate from #19). Schema change **needs D1 review**.

## 1. Privacy contact, grievance officer, `rights_response_days`

| Route                                     | Permission                                                 | Notes                                                                                                                                                                                                                 |
| ----------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET/PUT /api/v1/privacy-centre/settings` | `manage` on module `consent` (D1's addendum, 22 Dec 15:40) | PUT replaces `privacy_contact` (name, email, postal address), `grievance_officer` (name + email, both or neither) and `rights_response_days`. No `tenant_id` is read from the request; the body rejects unknown keys. |

- **`rights_response_days`:** nullable, **no default**. A positive integer from 1 to 365 or `null` (clears it). Anything else is `400`. The database check
  (`ck_tenant_rights_response_days`) now also stops at 365. While `null`, new requests have `due_at: null` and `sla_configured: false` (unchanged behaviour of
  M15); once set, new requests get `received_at + days`. Existing requests keep the due date they were created with.
- **Encryption:** names, emails and the address are sealed (`enc1:<base64>`, `EnvelopeCipher`, context `<tenantId>:tenant_profiles.<column>`). New columns:
  `privacy_contact_address`, `grievance_officer_name`, `grievance_officer_email` (migration `20261228090000_privacy_centre_contact_settings`, `db:drift` clean).
  `privacy_contact_phone` is not editable here and stays as it was.
- **Audit:** `privacy_centre.settings_updated`, metadata `{ contactSet, addressSet, officerSet, rightsResponseDays }` only (booleans and the day count).
- **Publish** now reads the sealed contact. A tenant without a profile row (every onboarding-created workspace: nothing created one before) gets one on
  the first save, with `legal_name` = the workspace name, as the document generator already assumes.
- **Public centre** (`GET /public/privacy-centres/{slug}`) also returns `privacy_contact.postal_address` and `grievance_officer` (null/null unless both set);
  `/p/{slug}` shows them as plain text lines. No layout change.
- **Screen:** `/privacy/centre/contact` (link on `/privacy/centre`), guarded by `manage` on `consent` on the page and by the route.

### Role status

`rbac.ts` is untouched; D1's `fix/d2-roles-rbac` (#22) is merged in, so PRIVACY_OFFICER manages these settings (API test and the existing officer e2e pass).
consent:manage, else 403", so it passes before and after D1's `fix/d2-roles-rbac` merges. **After that merge:** re-run `pnpm test`, and add a Playwright
check that the officer opens `/privacy/centre/contact`, saves, and publishes (D1 also changes the existing "officer sees no ... `/privacy/centre`" e2e step).

### Tests

- `packages/privacy/test/rights-grievances.test.ts` > "M14 settings": `due_at` null before / present after / null again; 0, -3, 2.5, "10", 366, 100000 refused, 365 and
  `null` accepted; unknown key (`tenant_id`) refused; contact encrypted at rest and absent from audit rows; AUDITOR and DEPARTMENT_OWNER get 403; tenant B cannot see A's values.
- `apps/web/test/release-gates` (T02, T03): the new operations are covered by the generic sweeps through `route-cases.ts`.
- `apps/web/e2e/consent-privacy.spec.ts`: publish is refused with no contact, the contact screen refuses 400 days and saves, then publishing works from the UI
  (the e2e no longer seeds the tenant profile).

## 2. `/sdk/v1/sdk.js` from `apps/web`

- `apps/web/src/app/sdk/v1/sdk.js/route.ts`; bytes from `packages/web-sdk/dist/sdk.js`, built by `pnpm --filter @dpdp/web build` / `dev` (and so by the
  Dockerfile), inlined by `next.config.ts` (DefinePlugin). No hand-copied bundle. The served bytes are identical to `dist/sdk.js` (checked with `cmp`).
- Headers: `Content-Type: text/javascript; charset=utf-8`, `Cache-Control: public, max-age=31536000, immutable`, `Access-Control-Allow-Origin: *`,
  `Cross-Origin-Resource-Policy: cross-origin`, `X-Content-Type-Options: nosniff`. **CSP check:** `proxy.ts` sent `same-origin` resource policy on every path,
  which would block `<script src>` from another site; the matcher now skips `/sdk/v1/`. App pages keep their CSP and CORP (verified with `curl -I`).
  The customer's own CSP needs the SDK host in `script-src` (README).
- **SRI:** the Applications and Developer centre snippets carry `integrity="sha384-..."` of the bytes the server serves, plus `crossorigin="anonymous"`. Host =
  `PUBLIC_BASE_URL` (fallback `APP_BASE_URL`); the CDN hostname is **undecided** (23 Dec).
- **Test site / SDK e2e:** the site (4010) loads the SDK cross-origin from the app (4012) with its hash under a strict CSP; `?bad_sri=1` shows the browser refusing it.
  `pnpm e2e:sdk` now builds the web app first (slower).
- RUNBOOK: section 12 only exists on #19; the SDK delivery text is **section 13** here (and a verify step in section 3). After #19 merges, its two rows
  ("Where the SDK bundle is served from", "Gap: no screen sets the privacy contact") are stale and must be edited.

## Limitations

- `/sdk/v1/sdk.js` is `immutable`: once it has been served, a rebuild must give the same bytes or ship under a new path. Nothing enforces this in CI yet.
- Existing plain-text contact rows are still read (and then sealed on the next save). Nothing re-seals them in bulk.
- Not run here: `docker build` of the web image (the build step is in its `RUN pnpm --filter @dpdp/web build`), and the PRIVACY_OFFICER cases that need D1's role change.
