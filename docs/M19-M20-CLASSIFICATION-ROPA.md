# M19 Classification and M20 RoPA (D3)

| Field  | Value                                                                                                                                    |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Status | Services, routes, contracts and tests done. Served by `apps/web`. RoPA screens: `docs/D3-GOVERNANCE-SCREENS.md`.                         |
| Code   | `packages/governance/src/classification/`, `src/ropa/`                                                                                   |
| Tables | `classifications`, `processing_activities` + `_assets`, `_elements`, `_recipients`, `recipients` (no schema change)                      |
| API    | `docs/openapi.yaml` tag `governance`: `/classifications`, `/ropa`, `/ropa/export`, `/ropa/{id}`, `/ropa/{id}/transitions`, `/recipients` |
| Tests  | `packages/governance/test/ropa.test.ts`, `inventory-contract.test.ts`                                                                    |

## M19 classification

A category is a name, a description and a risk level (LOW to CRITICAL), defined by a person. The
platform does not classify data automatically. Categories are created and edited, never deleted
(assets and data elements point at them). A duplicate name in a workspace is `409`.

## M20 RoPA

A record maps one processing activity to its lawful ground, purpose (a D2 purpose, by id), data
assets (M17), data elements, recipients and processors, cross-border countries, retention rule and
owner/department.

**Save rules** (checked in the service, `422 validation_failed` with `details.errors[] = { field, code }`):

- a lawful ground, a purpose and at least one data asset are required;
- `LEGITIMATE_USE` needs `legitimate_use_clause`; `CONSENT` must not carry one (the database
  enforces the first rule too). The legal owner decides which Section 7 clause applies; the code
  only checks that one is named;
- `involves_cross_border` needs at least one country code, and country codes need the flag.

**References** must be in the same workspace: an ACTIVE purpose, ACTIVE data assets, an active
retention rule, an ACTIVE member as owner. Otherwise `422 invalid_reference`.

**Status:** `DRAFT` -> `IN_REVIEW` -> `APPROVED`; `DRAFT`/`IN_REVIEW`/`APPROVED` -> `ARCHIVED`;
`IN_REVIEW` -> `DRAFT`. `APPROVED` needs the `approve` permission (privacy officer, client admin;
not consultants or auditors) and stores the approver and time. **Editing an approved record sends
it back to `DRAFT` and clears the approval.** An archived record is final.

**CSV export** (`GET /ropa/export`, permission `export`): names only (no owner emails). Cells that
start with `=`, `+`, `-`, `@`, tab or CR get an apostrophe prefix, so a spreadsheet never runs them.
The response is JSON `{ file_name, content_type, csv, row_count }` because the route layer returns
JSON only. One audit event with the row count.

## Limitations

- Served by `apps/web`; the RoPA screens (list, builder, export) exist. Classification has no screen.
- The export is capped at 5000 records and is not a background job. A larger register is refused with
  422 (`export_too_large`), never cut off.
- Retention rules (M22) have no create/edit API yet, so a record can only link a rule that exists
  in the database. Rule management is Day 20.
- "Transfers" are stored as cross-border country codes only. There is no separate transfer
  register (data flows, M21, come later).
- Purposes are D2's. If a purpose is retired after a record links it, the record keeps the link.
- Approver and creator may be the same person. The spec does not require separation for the RoPA
  (it does for evidence, M38).
