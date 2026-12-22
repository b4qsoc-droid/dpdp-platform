# D2: M14 privacy centre and Data Principal identity verification

Branch `feature/consent-sdk` -> `develop`. Commits, in order: **schema proposal (needs D1 review)**,
**auth/database resolver (needs D1 review)**, then the feature (`@dpdp/privacy`).

## Routes (new package `@dpdp/privacy`, `createPrivacyRoutes()`; contract-tested against `docs/openapi.yaml`)

| Route                                                              | Auth                                          | Notes                                                                                                                                                  |
| ------------------------------------------------------------------ | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET/PUT /privacy-centre`                                          | session, `tenant_admin:manage` (CLIENT_ADMIN) | slug 3-40 `a-z0-9-`, reserved words refused, locked while published; branding allow-list: `logo_file_id`, `primary_color`, `accent_color`; no HTML/CSS |
| `POST /privacy-centre/publish`, `/unpublish`                       | same                                          | publish needs privacy contact name + email and at least one PUBLISHED notice (400 `privacy_contact_required`, `no_published_notice`); audited          |
| `GET /public/privacy-centres/{slug}`                               | public                                        | display name, branding, privacy contact, PUBLISHED notices (id, title, locale, version), `grievance_sla_days`; unknown = unpublished = same 404        |
| `GET /public/privacy-centres/{slug}/notices/{noticeVersionId}`     | public                                        | exact stored content of a PUBLISHED (or later SUPERSEDED) version                                                                                      |
| `POST .../verify/start`                                            | public                                        | always 202, same body shape for any email; `PHONE_OTP` returns 501                                                                                     |
| `POST .../verify/complete`                                         | public                                        | 30 min `dpdp_portal` cookie (HttpOnly, Secure, SameSite=Strict, path scoped to the slug) + CSRF token in the body                                      |
| `GET .../me/consents`, `POST .../me/consents/{purposeId}/withdraw` | portal cookie (+ `X-CSRF-Token` on POST)      | withdraw appends a WITHDRAWN event (source PRIVACY_CENTRE), a receipt and a `consent.withdrawn` outbox row                                             |

`GET /sdk/config` now returns `notice_url = ${publicBaseUrl}/p/{slug}/notices/{noticeVersionId}` while a centre is
published (`createConsentRoutes({ publicBaseUrl })`, pass `PUBLIC_BASE_URL`); otherwise `null`.

## How the identity check works

- OTP: 6 digits from `crypto.randomInt`, stored only as a keyed HMAC of `code:verification id` (LookupHasher domain `portal-otp`), 10 minute expiry, 5 attempts
  (counted atomically before the compare), single use (`PENDING -> VERIFIED` by one conditional update), constant-time
  compare. The email body is a greeting and the code. Neither email nor code is stored, audited or logged (a log-capture test).
- Rate limits (Redis): start per client IP hash, per email hash and per slug; complete per IP hash, per email hash and per slug;
  public reads per IP hash and per slug. 429 carries `Retry-After`.
- Session token: `base64url(claims).HMAC` (`LookupHasher`, domain `portal-session`), claims = tenant, centre, purpose,
  subject hash, consent lookup hashes, verification id, CSRF, expiry. A token for tenant A fails on tenant B's slug; it is read
  only by the `/me/*` routes, so it opens no admin, consent or API route.
- **Subject convention** (documented in `docs/DEVELOPER_2_TASKS.md` and the SDK README): the portal looks consent up under
  `CLIENT_REF` and `EMAIL` subjects whose hash is of the **normalised email**. A client backend must send the normalised
  email as `subject_ref` for the portal to find that person's consent.

## Verification (run on this branch)

- `pnpm lint`, `pnpm typecheck`, `pnpm format:check` clean; `pnpm --filter @dpdp/shared-types generate` no diff.
- `pnpm db:deploy` on the dev DB, `prisma migrate diff --exit-code` no difference, `pnpm db:verify-security` 34/34.
- `@dpdp/privacy`: 18 route tests + contract test (synthetic `@example.test` only): publish rules (contact, notice), slug rules,
  branding rejects HTML/CSS/unknown keys/bad logo, other roles and tenants denied, unknown vs unpublished identical 404, exact
  notice content, `notice_url`, OTP happy path (only hashes stored), wrong code, lockout after 5, replay, expiry, cross-tenant
  verification id, PHONE_OTP 501, rate limits, portal list scoped to the verified subject, withdraw flips `/processing/validate`
  to DENY (Bob untouched), missing/wrong CSRF 403, forged/expired token 401, tenant A token on tenant B's slug 401, wrong purpose
  403, portal cookie refused on admin routes, withdrawal works while the tenant is SUSPENDED, no email/code/CSRF in logs.

## Limitations (nothing is hidden)

- **No UI.** `apps/web` does not exist; these are JSON APIs only. Every response field is plain text or an id (no HTML) so a
  future server-rendered page can print it safely, but the `/p/{slug}` pages themselves are not built, so `notice_url` points at
  a page that does not exist yet.
- **EMAIL_OTP only.** `PHONE_OTP` returns 501. A person with no mailbox access cannot use the portal.
- The portal manages **consent only**. Verified `privacy_request` and `grievance` sessions can be issued, but M15/M16 (which
  consume them) are not built, so those sessions open no route yet.
- A logo is referenced by `logo_file_id` only; the file service and a public logo URL do not exist. The API checks the file is a
  scanned PNG/JPEG/WebP of the tenant.
- `grievance_sla_days` is the configured number (default 30, max 90); no sentence is invented around it.
- The code is emailed through the app's `Mailer`; in tests a capturing mailer replaces SMTP. Delivery failure is a 503.
- The portal finds consent only if the client sent the normalised email as `subject_ref` (see above).
- `portal_verifications` rows are not purged yet (no retention job); they hold hashes only.
- CSRF is a signed per-session token in a header (cookie is SameSite=Strict). The public routes have no CORS, as with the SDK routes.
- Plan entitlements are not checked on the public routes (a suspended tenant keeps its centre by design; a lapsed plan does too).

## Questions for D1 (needs review)

1. **Schema** (commit "schema: portal_verifications ..."): new `portal_verifications` table + enum `PortalPurpose`, because
   `identity_verifications.request_id` is required and no request exists before the email is verified. Hashes only; RLS via
   `app_apply_tenant_rls()`. M15 will still use `identity_verifications` for request-bound checks. OK, or prefer a nullable `request_id`?
2. **Resolver** (commit "auth,database: privacy-centre slug resolver"): `ContextSource` gains `privacy_centre`;
   `resolvePrivacyCentreSlug` (database/internal) and `resolvePrivacyCentreContext` (auth) wrap `app_resolve_privacy_centre()`
   and mint a `DATA_PRINCIPAL` tenant context. Public handlers call it themselves (same pattern as `defineKeyRoute`). Do you want a
   native `defineRoute` auth mode `privacy_centre`?
3. **`ref_type` in the consent API.** The brief says the subject is `HMAC("email:" + email)`; the consent API stores
   `CLIENT_REF:<subject_ref>` and has no `ref_type` field, so `email:` can never match. I match `CLIENT_REF:<email>` and
   `EMAIL:<email>` instead. Confirm, or add `ref_type` (then `email` becomes first class).
4. Where does the portal CSRF/session helper belong long term (auth package, for M15/M16 and a future UI)?
5. Public-route CORS and the `/p/{slug}` page host: D1/apps/web.
6. `ESLint`: `packages/privacy/test/**` joins the consent test override (owner client); `@dpdp/consent` is a **dev**
   dependency of `@dpdp/privacy` for tests only (it mounts `/processing/validate`). `src` never imports it.
7. Retention: who purges `portal_verifications` (suggest the retention worker, rows older than 1 day)?
