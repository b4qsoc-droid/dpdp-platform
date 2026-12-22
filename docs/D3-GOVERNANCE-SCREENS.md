# D3 P0 screens: data inventory, RoPA, evidence, evidence review

| Field   | Value                                                                                                                                                    |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Modules | M17 data inventory, M20 RoPA, M29 evidence, M38 evidence review                                                                                          |
| Routes  | `/governance/inventory`, `/governance/inventory/[id]`, `/governance/ropa`, `/governance/ropa/new`, `/governance/evidence`, `/governance/evidence/review` |
| Code    | `apps/web/src/app/(app)/governance/**`, `apps/web/src/components/governance/`, `apps/web/src/lib/governance*.ts`                                         |
| Tests   | `apps/web/e2e/governance.spec.ts` (full journey), `apps/web/e2e/governance-denied.spec.ts` (denied access)                                               |
| Shots   | `docs/screenshots/21-…` to `24-…` (`pnpm e2e:screenshots`)                                                                                               |

The screens follow D1's compliance screens: server components read through `lib/api`, small client components
act through `lib/client-api`, components come from `@dpdp/ui`. No screen decides access: the API does, and the
screens only react to its answers (401, 403, 404, 409, 422, 429 with the error envelope's message).

## What each screen does

- **Data inventory.** Cursor-paged list, create and edit form (name, type, source, storage location, hosting
  country, category, hosting vendor, owner, description, safeguards, status) and a CSV import. The import is
  all or nothing: the server validates every row first and stores nothing when one fails; the screen lists the
  refusal row by row (row number, column name, a plain sentence for the code). Cell values are never shown back.
- **RoPA.** Register list, a builder (lawful ground and, for legitimate use, the Section 7 clause letter;
  purpose by id; systems from the inventory; processors and other recipients, with a small add-recipient form;
  retention rule; cross-border transfer countries; children's data flag) and a CSV export. A register over
  5000 records is refused with 422 (`details.code = export_too_large`) and the screen says so.
- **Evidence.** Upload goes browser to storage with the signed URL the API returns (the file is hashed in the
  browser; the server checks size, content type and hash again). Fields: title, source, date collected, scope,
  expiry, links to controls. Files show **Pending scan**; the page says plainly that a file stays pending until the scanner has checked it, and that it stays pending where no scanner runs.
- **Evidence review.** Queue of submitted and in-review items with approve or reject, a rationale and a
  `valid_until`. The uploader cannot decide on their own upload: the controls are disabled and say why (the API
  refuses with 403 `separation_of_duties` as well). A file that has not been scanned cannot be approved (the
  Approve option is disabled with the reason; the API answers 409); it can still be rejected.
- **Navigation.** "Governance" is shown only to roles that may read the registers (`governanceReadable`).

## Limitations (also in the PR)

- **The scanner depends on the environment.** The worker's file-scan queue records through `recordScanResult`; `FILE_SCANNER` is `off` in `.env.example` and `clamav` in the staging compose. The screens do not know whether a scanner runs: they say a file stays pending until
  it is scanned, and that it stays pending where no scanner runs. With `FILE_SCANNER=off` uploaded files cannot be
  approved or downloaded. The e2e test marks a file clean through that same service call
  (`markScanClean` in `e2e/governance-helpers.ts`); nothing in the app can do it.
- **No list of purposes.** D2's purposes API is not served yet, so the RoPA builder takes the purpose **id**
  (UUID). The e2e test seeds a purpose row.
- **Department owners see no Governance screens.** They hold read grants, but the router refuses a list read
  without an owner or department filter and the governance lists have none yet, so the menu item is hidden and
  the pages answer "no access". Fixing this means adding the filter to the list routes (D3) and the matching
  scope in `can()` (D1).
- **CSV import has no dry-run.** The refusal list appears after an attempt; nothing is stored on a refusal.
- **RoPA records cannot be edited or moved out of Draft in these screens** (API: `PATCH /ropa/{id}` and
  `POST /ropa/{id}/transitions`). Departments and data elements are not selectable in the asset form (no list
  API); the CSV import sets both by name.
- Evidence can be linked to controls at upload time only; linking later (`POST /evidence/{id}/links`) has no
  screen. Tasks and findings as link targets are not offered.
- Governance operations in `docs/openapi.yaml` stay `x-status: planned`: D1's contract test builds the route
  table without the governance routes (mounted by `apps/web` through `extraRoutes`).
- Retention, erasure, breach, vendors and audits have screens (`docs/D3-GOVERNANCE-P1-SCREENS.md`). Risk, DPIA and the data map have none.

## Changes outside D3's files (for D1 review)

- `packages/auth/src/server.ts`: new `extraRoutes` option on `createAuthServer`. The routes go through the same
  router (session, MFA, entitlement, permission checks unchanged).
- `apps/web/src/lib/server.ts`: mounts `createGovernanceRoutes({ storage })` with the S3 storage.
- `apps/web/src/lib/client-api.ts`: `send()` takes optional extra headers (`Idempotency-Key`) and returns
  `details` of the error envelope. Existing callers are unchanged.
- `apps/web/src/proxy.ts`: the CSP `connect-src` adds the storage origin **on `/governance/evidence*` only**.
- `apps/web/src/lib/role-hints.ts`, `components/app-shell.tsx`: `governanceReadable` and the Governance item.
- `docker-compose.yml` (`objectstore-init`): sets a CORS rule on the quarantine bucket so the browser can PUT
  to it from the app's origin. **Production must set the same rule on the managed bucket** (allow `PUT` from
  the app origin, any header).
- `docs/openapi.yaml`: `GET /ropa/export` documents 422. D3's own service now enforces it (before, it cut
  the export off silently at 5000 rows).
