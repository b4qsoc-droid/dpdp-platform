# D3 integration review: what is built, what D1 and D2 must supply

| Field   | Value                                                                                                                                                            |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Date    | 18 Dec 2026                                                                                                                                                      |
| Scope   | D3 governance modules M17 to M39 (M18 is P2 and not built)                                                                                                       |
| Honesty | Everything below is service-level and database-level. **Nothing is served over HTTP and there is no UI**, because `apps/web` and `apps/worker` do not exist yet. |

## 1. What D3 has built

`packages/governance`: services, route definitions (`createGovernanceRoutes({ storage })`), OpenAPI
contracts (`x-status: planned`), docs per module and tests. About 201 governance tests, run against a real
PostgreSQL with RLS. One test also runs against the real local object store.

| Module             | Built                                                                                 | Doc                                         |
| ------------------ | ------------------------------------------------------------------------------------- | ------------------------------------------- |
| Case engine        | State machine only (pure logic, 20 tests). Not stored in a `cases` table: waits on D1 | `proposals/D3-case-engine-schema.md`        |
| M17, M19, M20, M21 | Inventory, categories, RoPA, data flows                                               | `M17-...`, `M19-M20-...`, `M30-M21-M39-...` |
| M22, M23           | Retention rules, legal holds, erasure                                                 | `M22-...`, `M23-M26-...`                    |
| M24, M25, M26      | Vendors, risk, DPIA, breach                                                           | `M24-M25-...`, `M23-M26-...`                |
| M29, M38           | Evidence, review, expiry                                                              | `M29-M38-EVIDENCE.md`                       |
| M30, M39           | Audits, findings, consultant scopes                                                   | `M30-M21-M39-...`                           |

Not built: M18 (P2, off), any UI, any worker, any scanner, case engine persistence, rights and
grievance cases (D2's tables and flows).

## 2. Release gates owned by D3: honest status

| Gate                                               | Requirement                                                                                          | Proven by tests                                                                                                                                                                                                | Not proven                                                                                                          |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| **T08** Governance                                 | Inventory/RoPA link; retention due task; legal hold blocks deletion; processor closure evidence kept | RoPA links assets; review task created when due and never deletes; a hold blocks erasure at create, approve, start and complete; each processor task has its own evidence and the parent cannot complete first | Nothing runs the retention job on a schedule. No UI or HTTP                                                         |
| **T09** Breach                                     | Awareness clock; immediate task; 72 h reminder; extension audit; delivery proof                      | `aware_at` fixed, deadline `aware_at + 72 h` (also a DB check); three tasks created in one transaction; extension needs reference and reason and is audited; SENT needs delivery proof; close gates            | Reminders are tasks with due dates only: no worker raises them. Closing gates are product rules for the legal owner |
| **T02** Isolation                                  | Includes file URLs, exports, jobs                                                                    | Every service has cross-tenant 404 tests; evidence download refused across tenants; exports are tenant-scoped; jobs run under `withTenantJob` and touch only their tenant                                      | No HTTP-level or Playwright run; no test through the real router                                                    |
| **T10** Expired/rejected evidence blocks readiness | Evidence stops counting                                                                              | Expiry and rejection set `VERIFIED` controls back to `IN_REVIEW` with history and an `evidence.invalidated` event                                                                                              | **The readiness engine is D1's and does not exist**, so "blocks readiness" is not proven end to end                 |

## 3. What D1 must supply (blocking, in order)

1. **`apps/web` router mount.** Mount `createGovernanceRoutes({ storage })` from `@dpdp/governance/routes`
   and pass an `ObjectStorage` built with `createS3Storage(loadStorageConfig())`.
2. **Auditor access in the router.** The router checks a module permission with no audit id, and `can()`
   refuses a scoped auditor for `audits` without one (pinned by a test). The router must defer to the
   handler, or pass the id.
3. **`apps/worker` and queues.** D3 supplies the entry points; D1 schedules them (one job per tenant, payload
   from `tenantJobPayload(ctx)`):
   - `runEvidenceExpiryJob` (nightly)
   - `runRetentionReviewJob` (nightly)
   - `runVendorReviewJob` (nightly)
   - a reminder pass over `tasks.due_at` for incident, retention, vendor and finding tasks
4. **Malware scanner.** The `files` queue must call `recordScanResult(db, ctx, storage, fileObjectId, result)`.
   Until then no uploaded file can be approved or downloaded.
5. **Readiness engine** consuming `evidence.invalidated` (T10).
6. **Schema review** of `docs/proposals/D3-case-engine-schema.md`: `cases`/`case_events`, import batches,
   evidence links to cases and vendors, an `inventory`/`retention` RBAC key (D3 reuses `ropa` today).
7. **Personal-data columns.** Vendor contact e-mail, DPIA assessor name and audit lead name are plain text.
   They are not stored by D3 until an encrypted column exists.
8. **SDF.** `is_sdf_periodic` and the `SDF_INDEPENDENT` audit type stay unsettable until D1's compliance
   engine has an approved SDF applicability result.

## 4. Changes D3 made to D1 files (please review)

- `docs/openapi.yaml`, `docs/events.md`, `packages/shared-types/src/index.ts`: new `evidence.invalidated`
  event and all governance operations.
- `eslint.config.mjs`: governance tests may import `@dpdp/database/test-support`.
- `pnpm-workspace.yaml`: **pnpm added `minimumReleaseAgeExclude` for the AWS SDK versions** during install.
  This relaxes a supply-chain policy for those packages and needs an explicit decision.
- D3 writes `controls` and `control_status_events` (existing columns) when evidence is invalidated.
- Idempotency helper and storage code live in `packages/governance`: promote to shared packages if D2 needs them.

## 5. What D2 must know

- Rights and grievances are D2's. D3 reads nothing from them except `privacy_request_id` on an erasure task.
- Erasure from a privacy request: D2 should create the task with `source = PRIVACY_REQUEST` through D3's
  service (not by importing it: use an outbox event or a shared interface). Rights state names in
  `cases/types.ts` follow the blueprint list. There is still no exit from `identity_pending` for a failed
  verification: D2/GRC to decide.
- Legal holds block erasure only where D3's `findBlockingHolds` is called. D2 must not delete data by another path.

## 6. Known limitations across D3

- Free-text fields (descriptions, rationales, notes) must not carry personal data. No automatic check exists.
- Retention cannot tell which records are past their period: Phase 1 has no data-level timestamps.
- Statutory timelines are not hard-coded except the 72 h incident report window the schema already checks.
  CERT-In has no deadline. All closing gates and wording are for the legal owner to validate.
- Runs on Node 24 locally while the project requires 26.15.
- Nothing is committed or pushed. All work is in the working tree on `feature/privacy-ops`.

## 7. Suggested next steps for D3

1. Commit in logical pieces and open a PR to `develop` (needs the user's go-ahead).
2. Ask D1 for items 1 to 4 above; they unblock real T02, T08 and T09 runs.
3. Once `apps/web` exists: HTTP-level cross-tenant tests, then the UI pages for the P0 modules (M17, M20, M29, M38).
