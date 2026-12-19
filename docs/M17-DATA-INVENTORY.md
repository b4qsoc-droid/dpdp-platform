# M17 Data inventory (D3)

| Field  | Value                                                                                                     |
| ------ | --------------------------------------------------------------------------------------------------------- |
| Status | Service, routes, contract and tests done. Served by `apps/web`; screens: `docs/D3-GOVERNANCE-SCREENS.md`. |
| Code   | `packages/governance/src/inventory/` (`schemas.ts`, `csv.ts`, `service.ts`, `routes.ts`)                  |
| Tables | `data_assets`, `data_asset_elements` (existing, no schema change)                                         |
| API    | `docs/openapi.yaml` tag `governance`: `/data-assets`, `/data-assets/{id}`, `/data-assets/import`          |
| Tests  | `packages/governance/test/inventory-*.test.ts` (CSV, service + RLS, routes, contract)                     |

## Behaviour

- An entry describes a **system** that holds personal data: name, type, source, owner, department,
  category (classification), hosting vendor, storage location, hosting country, safeguards, data
  elements. It holds no personal data itself.
- Entries are **retired** (`status = RETIRED`), never deleted.
- Names are unique per workspace. A duplicate is `409 conflict`.
- Every reference (department, owner, category, vendor, data elements) must belong to the same
  workspace, otherwise `422 invalid_reference`. The owner must be an ACTIVE member. The database
  also rejects cross-tenant links through composite foreign keys.
- Another workspace's id returns `404`, never `403`.
- Create and import need an `Idempotency-Key`. A retry with the same key and body returns the first
  result. The same key with another body is `409`.
- Audit events: `data_asset.created`, `.updated`, `.retired`, `.imported`. Metadata holds enum
  values and counts only.

## CSV import (all or nothing)

Columns: `name`, `asset_type` (required); `description`, `source`, `department`, `owner_email`,
`category`, `hosting_vendor`, `storage_location`, `hosting_country_code`, `safeguards`,
`data_elements` (`;` separated). Limits: 1000 rows, 20 columns, 1 MB.

1. The file is parsed and every row validated.
2. Names are resolved inside the workspace (case-insensitive). Existing entry names are refused.
3. If any row has a problem, **nothing is written** and the response is `422 import_rejected` with
   `details.errors[] = { row, column, code }`. The report never contains cell values.
4. Otherwise all rows, links and one audit event are written in one transaction.

## Limitations

- RBAC module key: `inventory` (the data-asset routes), plan feature `module.inventory`. Import and CSV rules are unchanged.
- Served by `apps/web` (`createGovernanceRoutes`) and used by the inventory screens
  (`docs/D3-GOVERNANCE-SCREENS.md`). The OpenAPI operations stay `x-status: planned` until D1's
  contract test includes the governance routes.
- Route-level tests call the handlers with a context built in the test. The router's own
  permission step is covered by checking `can()` against each declared permission, not by an HTTP
  request.
- Recipients are not stored on an entry. See `docs/proposals/D3-case-engine-schema.md` section 6.
- Import reports are not persisted.
- No data discovery (M18 is P2 and stays off). The platform does not classify data automatically.
