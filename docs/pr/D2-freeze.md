# D2 freeze hardening (22 Dec 2026): `fix/d2-freeze` to `develop`

Fixes, docs and test evidence only. No new feature. Written for qcc, D1 and D3.

## What changed

| Area                    | Change                                                                                                                                                                                                                                                                                 |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SDK e2e port            | `TEST_SITE_PORT` (default 4010; the API is port + 1) in the test-site server, the seed, `playwright.config.ts`, `tests/e2e/sdk.spec.ts`. A reused seed updates its tracker patterns to the port. `scripts/e2e-sdk.mjs` needed no change (it passes the environment on). CI keeps 4010. |
| D2 staging seed         | `pnpm db:seed-d2-staging -- --tenant <slug> --confirm-synthetic` (`packages/consent/scripts/seed-staging-d2.ts`, test `seed-staging-d2.test.ts`). Synthetic, idempotent, no users, no approvals, no legal text. See RUNBOOK section 12.                                                |
| RUNBOOK section 12      | D2 staging needs (**needs D1 review**: D1's file, D2's own section).                                                                                                                                                                                                                   |
| UAT guide part 2        | 17 step-by-step journeys (D1 to D17) for a non-developer.                                                                                                                                                                                                                              |
| `D2-acceptance.md`      | Manual steps with empty Result column for T05.9, T06.7, T07.8; T06.8 stays GAP; inputs pending from GRC/legal; last-run table.                                                                                                                                                         |
| Bug sweep               | New e2e `apps/web/e2e/d2-sweep.spec.ts`: 22 D2 screens x 4 roles on a fresh workspace with the staging seed, empty states, the public centre, no personal data in URLs.                                                                                                                |
| Fix: cookies 404        | An unknown application on the cookies screen showed "access denied"; it is now the 404 page like every other detail screen. Test: the sweep.                                                                                                                                           |
| Fix: hard-coded `what=` | 20 `AccessDenied`/`LoadError` subjects were English literals. Now `consent.what.*` in `en.json`; the lint rule also checks the `what` attribute. Test: `no-hardcoded-ui-strings.test.ts` (invalid and valid cases).                                                                    |
| Fix: load errors        | `LoadError` shows the catalogue sentence for the API error code (`describeError`), not the raw API message in every language. Test: `test/load-error.test.tsx`.                                                                                                                        |

## Checked and clean (no change needed)

- No raw stack, `undefined`, `NaN`, `[object Object]` or "Application error" on any of the 22 screens for any of the four roles (sweep).
- No uncaught page error; no URL the browser requested contained an email address or a 10-digit number. The ledger URL carries the subject's opaque id, not a reference.
- Server code of the D2 packages writes no log lines of its own; the SDK's `console.error` calls print error objects, never the subject reference.
- Public centre: published slug renders; unknown slug, unknown notice id and a malformed id are real HTTP 404s.
- Empty states for requests, grievances and the webhook delivery log say what happens next.

## Found and **not** fixed (reason)

1. **Not-found and access-denied pages in the app shell answer HTTP 200** (the page content is right). Cross-cutting (Next streaming in the shared layout, D1's area); I did not check D1's own screens. D1 to decide.
2. **PRIVACY_OFFICER is denied Applications, Webhooks, Developers and Privacy centre** (`GET /applications` needs `tenant_admin:manage`; PR notes item 14). Needs a product or D1 decision.
3. **DEPARTMENT_OWNER is denied Grievances** (PR notes item 13). Decision pending.
4. **AUDITOR without an audit scope is denied every D2 screen.** This is D1's rule (`rbac.ts`: no AUDIT scope, no engagement); the denial is clean.
5. **No screen sets the privacy contact or `rights_response_days`** (D1's tenant profile): publishing the centre from the UI and any due date on a request depend on it.
6. **SDK hosting for staging is undecided**; the install snippet shows `<sdk-host>`. The seeded domain `staging-site.example.test` is PENDING and cannot be verified. Both block UAT steps D4 to D6 until someone supplies a test page.
7. **The UAT guide's older table still says "D2: Not built"**. D3's PR #16 rewrites that same table, so I did not touch it (it would conflict); part 2 says it supersedes that row. D3: please change the row when #16 merges.
8. **KMS adapter** (release blocker, D1) is unchanged: T07.8 stays MANUAL and blocked.

## Needs

- **D1:** review RUNBOOK section 12; KMS adapter; privacy contact and `rights_response_days` setting; decisions 1 to 3 above; SDK hosting path.
- **D3:** change the stale D2 row in the UAT guide table after #16 merges.
- **qcc:** the SDK host and a public HTTPS webhook receiver for UAT; confirm port 4010's owner (I did not stop any other project's container: `TEST_SITE_PORT=4110` was used).
