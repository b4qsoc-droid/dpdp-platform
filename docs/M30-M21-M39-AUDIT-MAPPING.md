# M30 Audit and findings, M21 Data mapping, M39 Consultant workspace (D3)

| Field  | Value                                                                                                                                                                                |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Status | Services, routes, contracts and tests done. Audits and findings are served by `apps/web` with screens (`docs/D3-GOVERNANCE-P1-SCREENS.md`). Mapping and the data map have no screen. |
| Code   | `packages/governance/src/audits/`, `src/dataflows/`                                                                                                                                  |
| Tables | `audits`, `findings`, `data_flows` (no schema change)                                                                                                                                |
| API    | `docs/openapi.yaml` tag `governance`: `/audits`, `/findings` (+ `/transitions`, `/retest`), `/data-flows` (+ `/export`)                                                              |
| Tests  | `packages/governance/test/audits-dataflows.test.ts`                                                                                                                                  |

## M30 Audits and findings

**Audit:** `PLANNED` -> `FIELDWORK` -> `REPORTING` -> `CLOSED` (REPORTING may return to FIELDWORK).
Closing needs the `approve` permission and is final: no edits and no new findings. The audit shows
its finding counts per status.

**Finding:** `OPEN` -> `REMEDIATION` -> `RETEST` -> `CLOSED`, with the gates:

- `REMEDIATION` needs a remediation plan, an owner and a due date.
- Entering `RETEST` **clears any earlier retest result**, so an old pass cannot close it.
- `POST /findings/{id}/retest` records `PASSED` or `FAILED` (only in `RETEST`). `FAILED` sends the finding
  back to `REMEDIATION`.
- `CLOSED` needs a passed retest, and records who closed it and when.
- `RISK_ACCEPTED` (from any open state) needs a written plan and the `approve` permission. It is final.

A finding belongs to an audit, an assessment or a control (checked in the API schema and in the
service). Evidence attaches to a finding through `POST /evidence/{id}/links` (M29).

**Auditor access:** an auditor gets scoped, read-only access through a `MembershipScope(AUDIT)` naming the
audits they may see. Every object route checks `can()` with the audit id, and the list routes narrow an
auditor to their scoped audits. An audit (or a finding of an audit) outside their scope is **404**, as if it did
not exist. An auditor with no audit scope is refused everywhere. Auditors can never change anything. The routes
carry `auditScoped: true`, so the router lets a scoped auditor reach the handler (see Limitations).

Not settable: the `SDF_INDEPENDENT` audit type (it names a Significant Data Fiduciary obligation and
needs an approved SDF applicability result from D1) and the lead auditor's name (a plain-text
personal-data column).

## M21 Data mapping

A flow records where data goes: from a system in the inventory (M17) to **exactly one** destination, either
another system or a recipient (M20). It is a table with a CSV export, **not a graph**.

- A flow cannot go from a system to itself, and neither end can be a retired system.
- `is_cross_border` and `destination_country_code` go together.
- Everything is checked within the workspace. Another tenant's systems, recipients and activities are refused.
- `GET /data-flows/export` returns names only, formula-safe, with one audit event carrying the row count. More than 5000 flows is refused with 422 (`details.code = export_too_large`) instead of being cut off.
- A flow can be removed (it is configuration, not a legal record), audited. Only roles that hold `delete` can.
- A flow is owned like its source system for object-level checks.

No data discovery: M18 stays off. A person records each flow.

## M39 Consultant workspace

There is no separate engine, as the blueprint says. A consultant's access is the role's default modules,
narrowed by a `MODULE` scope, and always without `approve`. The tests pin this: a consultant scoped to
`evidence` reaches evidence only, an unscoped consultant reads the registers but cannot approve, and a tenant
without the module's entitlement is refused.

## Limitations

- **Router change for auditors (D1 file, flagged for review).** The router checked a module-level permission with no
  audit id, and `can()` refuses an auditor for `audits` without one, so a scoped auditor never reached the handlers.
  `defineRoute` now takes `auditScoped: true`: for an AUDITOR the route-level check passes the first audit in their
  scope (an auditor with no AUDIT scope is still refused), and the handler then checks the exact audit.
  Proven through the real router in `apps/web/e2e/governance-audits.spec.ts`.
- **Remediation owners.** A department owner holds `update` only on `audits`, and only through the owner-scoped
  branch: the finding update, transition and retest routes carry `objectScoped: true` and the handler passes the
  finding's `owner_user_id` to `can()`. Own finding: allowed. Another owner's finding or one with no owner:
  403 `out_of_scope`. Reading or listing audits and findings: 403 (no `read` grant). Accepting a finding's risk
  needs `approve`, which they do not have.
- The daily reminder scan mails client admins and privacy officers about an open finding past its due date (category and link only).
- Retest results are `PASSED` or `FAILED` only: there are no retest notes (the column is a short result).
- The audit lead's name and any SDF audit need D1's schema and applicability work.
- Flow descriptions are free text: no personal data.
- Served by `apps/web`; screens: `docs/D3-GOVERNANCE-P1-SCREENS.md`. An audit's own details cannot be edited on screen.
