# Proposal: D3 case engine and governance schema additions

| Field    | Value                                                                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status   | **Nothing here is applied.** The `cases`/`case_events` migration was reverted on 18 Dec (see "Decided: Option A"). Everything else is still a proposal. |
| Author   | D3 (Data Governance)                                                                                                                                    |
| Reviewer | D1 (schema owner). D2 for anything touching `privacy_requests`/`grievances`.                                                                            |
| Date     | 17 Dec 2026                                                                                                                                             |

CLAUDE.md rule 4: schema changes go through a PR that D1 reviews. This file lists what D3 found
and what it would like to add, so D1 can accept, change or reject it before any migration exists.

## Decided: Option A (21 Dec 2026): one source of truth for case status

The `cases` / `case_events` tables (3.1) duplicate state that already lives elsewhere on `develop`:
`privacy_requests` + `privacy_request_events` and `grievances` + `grievance_events` (D2),
`incidents` (`IncidentStatus`, M26) and `deletion_tasks` (M23). Two tables holding the status of one
request would drift. The migration and the shared-types case contract were therefore reverted. The pure
state machine (`packages/governance/src/cases`) and its tests stay.

**Option A (decided, approved by the product owner on 21 Dec 2026): the state machine stays a library.** Each module keeps its own table and
status column and calls the library for legal transitions and reason rules. No schema change, no
shared table; D2 adopts the library when it wants to. Cost: no single cross-module "all cases" query;
a dashboard has to union the per-module tables.

**Option B: a shared `cases` table** replaces the per-module status columns. One history and one
query, but it migrates D2's `privacy_requests`/`grievances` and D3's `incidents`/`deletion_tasks`
and changes D2's contract. Needs Yash (schema) and Rohit (D2 tables) to agree first.

**Decision: Option A.** The case engine stays a shared library (`packages/governance/src/cases`).
Rights, grievances, breach and erasure keep their own tables and status columns and call the library
for legal transitions and reason rules. Option B is not planned for Phase 1. Consequences:

- No schema change and no change for D2.
- The 7 unserved `/cases` operations (all `x-status: planned`) and the case-engine schemas that only they
  used were removed from `docs/openapi.yaml` and the generated types.
- There is no cross-module "all cases" query in Phase 1 (listed in the D3 known limitations).

## 1. What already exists (reused, nothing duplicated)

| Need                        | Existing table(s)                                                                   | Owner |
| --------------------------- | ----------------------------------------------------------------------------------- | ----- |
| M17 inventory               | `data_assets`, `data_asset_elements`, `classifications` (M19), `recipients`         | D3    |
| M20 RoPA                    | `processing_activities` + `_elements`, `_assets`, `_recipients`                     | D3    |
| M21 data mapping            | `data_flows`                                                                        | D3    |
| M22 retention               | `retention_rules`, `legal_holds`                                                    | D3    |
| M23 erasure                 | `deletion_tasks` (self-referencing subtasks, `confirmation_evidence_id`)            | D3    |
| M24 vendors                 | `vendors`, `vendor_contracts`, `vendor_assessments`                                 | D3    |
| M25 risk / DPIA             | `risks`, `dpias`                                                                    | D3    |
| M26 breach                  | `incidents`, `incident_notifications`, `incident_actions`, `incident_data_elements` | D3    |
| M29 / M38 evidence          | `file_objects`, `evidence`, `evidence_links`, `evidence_reviews`                    | D3    |
| M30 audit / findings        | `audits`, `findings`                                                                | D3    |
| Tasks with owner and due_at | `tasks` (`source_type`, `source_id`, `reopen_count`)                                | D1    |
| Rights, grievances          | `privacy_requests` + `_events` + `_actions`, `grievances` + `_events`               | D2    |
| Audit trail                 | `audit_events` (hash-chained)                                                       | D1    |

## 2. What is missing

1. **No case table.** `case_id` / `case_type` appear in `docs/events.md` and `openapi.yaml`, but no
   table holds a generic case, and there is no generic `case_events` history. Rights and
   grievances have their own event tables (D2). Erasure and breach have status columns but no
   per-transition history table.
2. **No import-batch table for inventory CSV.** `consent_import_batches` is consent-specific.
   M17 needs an all-or-nothing import with a row-level error report.
3. **No RBAC module keys** for inventory, retention and erasure (`packages/auth/src/rbac.ts`, D1).

## 3. Proposed additions (Prisma, for review)

### 3.1 `cases` and `case_events` (reverted, not applied; see "Decided: Option A")

```prisma
enum CaseType {
  RETENTION_REVIEW
  ERASURE
  BREACH
  RIGHTS
  GRIEVANCE
  REGISTER_REVIEW
}

enum CaseEventKind {
  CREATED
  TRANSITION
  REOPEN
  ESCALATE
}

/// Generic work item with a guarded state machine (packages/governance, cases/state-machine.ts).
model Case {
  id              String      @id @default(uuid(7)) @db.Uuid
  tenantId        String      @map("tenant_id") @db.Uuid
  tenant          Tenant      @relation(fields: [tenantId], references: [id], onDelete: Restrict)
  caseType        CaseType    @map("case_type")
  /// Lower-case workflow state. Validated per case_type by the service and a CHECK in the migration.
  status          String
  title           String
  assigneeUserId  String?     @map("assignee_user_id") @db.Uuid
  assignee        Membership? @relation("CaseAssignee", fields: [tenantId, assigneeUserId], references: [tenantId, userId], onDelete: Restrict)
  dueAt           DateTime?   @map("due_at")
  reopenCount     Int         @default(0) @map("reopen_count")
  escalationLevel Int         @default(0) @map("escalation_level")
  /// Originating object, e.g. "retention_rule", "incident", "deletion_task".
  sourceType      String?     @map("source_type")
  sourceId        String?     @map("source_id") @db.Uuid
  createdById     String      @map("created_by_id") @db.Uuid
  createdAt       DateTime    @default(now()) @map("created_at")
  updatedAt       DateTime    @updatedAt @map("updated_at")

  events CaseEvent[]

  @@unique([tenantId, id])
  @@index([tenantId, caseType, status, dueAt])
  @@index([tenantId, assigneeUserId, status])
  @@map("cases")
}

/// Append-only history. dpdp_app gets SELECT, INSERT only, plus an UPDATE/DELETE/TRUNCATE block
/// trigger, like grievance_events and privacy_request_events.
model CaseEvent {
  id          String        @id @default(uuid(7)) @db.Uuid
  tenantId    String        @map("tenant_id") @db.Uuid
  tenant      Tenant        @relation(fields: [tenantId], references: [id], onDelete: Restrict)
  caseId      String        @map("case_id") @db.Uuid
  case        Case          @relation(fields: [tenantId, caseId], references: [tenantId, id], onDelete: Restrict)
  kind        CaseEventKind
  fromStatus  String?       @map("from_status")
  toStatus    String        @map("to_status")
  actorUserId String        @map("actor_user_id") @db.Uuid
  /// Short note for the workflow. No personal data (same rule as audit metadata).
  reason      String?
  occurredAt  DateTime      @default(now()) @map("occurred_at")

  @@unique([tenantId, id])
  @@index([tenantId, caseId, occurredAt])
  @@map("case_events")
}
```

Migration must: add both tables to the append-only list for `case_events`, end with
`SELECT app_apply_tenant_rls();`, and add `case_events` to the append-only checks in
`verify-security.ts` (D1).

### 3.2 Linking existing D3 rows to a case (nullable, no data change)

`deletion_tasks.case_id` and `incidents.case_id`, each a composite FK to `cases(tenant_id, id)`.

**Open question for D1/D2: where does the status live?**

| Option                                                                                                 | Pros                                          | Cons                                                                                                  |
| ------------------------------------------------------------------------------------------------------ | --------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| **A (D3 recommends).** `cases.status` is authoritative. Domain rows mirror it in the same transaction. | One engine, one history, one timer scheduler. | Two columns can drift if code bypasses the service. Needs a service-only write path and a test.       |
| B. Domain rows keep their own status. `cases` only for `retention_review` / `register_review`.         | No change to D2 tables.                       | Erasure/breach lack per-transition history. The engine would only be a guard, not a shared case list. |

D2 decides separately whether `privacy_requests` and `grievances` join the engine. D3 builds
nothing in D2's tables.

### 3.3 `data_import_batches` (M17 CSV import)

```prisma
enum ImportBatchStatus {
  VALIDATING
  REJECTED
  APPLIED
}

model DataImportBatch {
  id           String            @id @default(uuid(7)) @db.Uuid
  tenantId     String            @map("tenant_id") @db.Uuid
  tenant       Tenant            @relation(fields: [tenantId], references: [id], onDelete: Restrict)
  target       String            // "data_assets" in Phase 1
  fileObjectId String            @map("file_object_id") @db.Uuid
  fileObject   FileObject        @relation(fields: [tenantId, fileObjectId], references: [tenantId, id], onDelete: Restrict)
  status       ImportBatchStatus @default(VALIDATING)
  rowCount     Int               @default(0) @map("row_count")
  errorCount   Int               @default(0) @map("error_count")
  /// [{ "row": 3, "column": "owner", "code": "unknown_owner" }]. Codes and positions only, never cell values.
  errorReport  Json              @default("[]") @map("error_report")
  createdById  String            @map("created_by_id") @db.Uuid
  createdAt    DateTime          @default(now()) @map("created_at")
  appliedAt    DateTime?         @map("applied_at")

  @@unique([tenantId, id])
  @@map("data_import_batches")
}
```

All-or-nothing: the batch is `APPLIED` only if `error_count = 0`; otherwise `REJECTED` and no row is written.

### 3.4 RBAC module keys (D1 owns `rbac.ts`)

`MODULES` has `ropa`, `vendors`, `risk`, `dpia`, `incidents`, `evidence`, `audits` but nothing for
inventory (M17), retention (M22), erasure (M23) or cases. Proposal: add `inventory`,
`retention`, `erasure`, `cases`, or confirm which existing key each should use. Until D1
decides, D3 routes are not implemented, so no permission is guessed.

## 4. Other items that block or shape D3 work

| Item                                         | Needed for                                        | Status                                                                                   |
| -------------------------------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `apps/web` (route layer, `defineRoute`)      | every API route and page                          | not in repo yet (D1 step 7)                                                              |
| `apps/worker`, `bullmq` 6.7.15               | case timers, retention due tasks, evidence expiry | dependency not installed; approval needed                                                |
| `@aws-sdk/client-s3` + presigner             | evidence upload, signed URLs, quarantine          | not installed; approval needed                                                           |
| Approved GRC templates / catalogue           | RoPA fields, retention rules, breach templates    | due 19-21 Dec from GRC                                                                   |
| Rights state list and "identity failed" path | rights case engine (D2)                           | the engine has no exit from `identity_pending` other than `verified`. D2/GRC to confirm. |

## 5. What D3 will not do

- Edit any D1 or D2 table, or apply this proposal before D1 approves it.
- Write statutory deadlines. `due_at` comes from the approved catalogue.
- Auto-delete data. The retention scheduler only creates review cases/tasks.

## 6. M17 findings (data inventory, built 17 Dec)

| Finding                                                                  | Impact                                                                                                                                                                             | Ask                                                                  |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `data_assets` has no link to recipients                                  | The spec lists "recipients" for M17. Today a recipient is reachable only through `processing_activity_recipients` (M20) and `data_flows` (M21). M17 does **not** store recipients. | D1: approve a `data_asset_recipients` join table, or accept via M21. |
| `data_import_batches` (section 3.3) is not applied                       | The CSV import is all-or-nothing and returns its row-level report in the response. The report and batch are **not persisted**. The audit event keeps counts only.                  | D1: approve section 3.3 if a stored report is required.              |
| Module key `ropa` is reused for inventory                                | Inventory and RoPA share one permission and the `module.ropa` entitlement.                                                                                                         | D1: confirm, or add an `inventory` key to `rbac.ts`.                 |
| Idempotency helper lives in `packages/governance` (`idempotency.ts`)     | No shared helper existed. It uses `idempotency_records` (D1). D2 will need the same.                                                                                               | D1: promote to a shared package.                                     |
| ESLint override for `packages/governance/test/**` (test-support allowed) | Needed to seed synthetic tenants for DB-backed tests. `@dpdp/database/internal`, Prisma and `pg` stay blocked.                                                                     | Approved by the product owner, 17 Dec.                               |
| Department owners cannot list or search inventory                        | `can()` refuses a module-level read for `DEPARTMENT_OWNER` without an owner or department filter. They can read and update entries they own through the object routes.             | D1/D2: decide on a filtered list.                                    |

## 7. M29/M38 findings (evidence, built 17 Dec)

| Finding                                                                               | Impact                                                                                                          | Ask                                                                  |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `evidence_links` has no case or vendor target                                         | The blueprint lists controls, tasks, cases and vendors. Only control, task and finding are linkable.            | D1: approve nullable `case_id` and `vendor_id` columns with a CHECK. |
| D3 writes `controls` and `control_status_events` (D1 tables, no schema change)        | Needed to send controls back to review when evidence expires. Uses the existing columns and the `SYSTEM` actor. | D1: confirm D3 may do this, or take over the control move.           |
| New outbox event `evidence.invalidated`                                               | Added to `docs/events.md`, `openapi.yaml` and `@dpdp/shared-types` (D1 files).                                  | D1: review the event contract.                                       |
| Malware scanner and worker are missing                                                | Uploaded files stay `PENDING`: they cannot be approved or downloaded.                                           | D1: `files` queue with ClamAV calling `recordScanResult`.            |
| `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` 3.1191.0 added to governance | Pinned version from `docs/ARCHITECTURE.md` section 6. Approved by the product owner, 17 Dec.                    | D1: move the storage code to a shared package if D2 needs uploads.   |
