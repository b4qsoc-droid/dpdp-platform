# M24 Vendors and M25 Privacy risk / DPIA (D3)

| Field  | Value                                                                                                                                                                                                                                     |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status | Services, routes, contracts, vendor review scheduler and tests done. Vendors are served by `apps/web` with a screen (`docs/D3-GOVERNANCE-P1-SCREENS.md`) and the worker runs the vendor review job nightly. Risk and DPIA have no screen. |
| Code   | `packages/governance/src/vendors/`, `src/risk/`                                                                                                                                                                                           |
| Tables | `vendors`, `vendor_contracts`, `vendor_assessments`, `risks`, `dpias`, plus `tasks` (D1). No schema change.                                                                                                                               |
| API    | `docs/openapi.yaml` tag `governance`: `/vendors` (+ `/transitions`, `/contracts`, `/assessments`), `/risks` (+ `/transitions`), `/dpias` (+ `/transitions`)                                                                               |
| Tests  | `packages/governance/test/vendors-risk.test.ts`                                                                                                                                                                                           |

## M24 Vendors

A vendor has a role (processor, fiduciary, no personal data), services, countries, an owner and a
status: `PROPOSED` -> `ACTIVE` <-> `UNDER_REVIEW` -> `OFFBOARDED` (final). **Activating needs the
`approve` permission.** An offboarded vendor cannot be edited and takes no new contracts or reviews.

- **Contracts:** type, dates, an optional evidence file, and a clause checklist (security
  safeguards, breach notification, deletion/return, sub-processing). A reviewer ticks the
  checklist; it is never inferred, and the platform does not judge whether a contract meets the
  Act. `dpa_on_file` on the vendor is only a fact: a processing agreement is recorded and has not
  expired.
- **Due diligence:** a person records a questionnaire (flat short answers, no personal data), a
  result and a rating. The vendor's due-diligence status and review dates follow it, and an open
  review task is closed.
- **Review scheduler:** `runVendorReviewJob(tenantJobPayload(ctx))` (queue `reminders`) creates one
  OPEN review task, assigned to the owner, for each ACTIVE or UNDER_REVIEW vendor past its review
  date. Tasks only: it changes no vendor data.

## M25 Risk register

Score = likelihood x impact on a 1 to 5 scale, **computed by the server** (the API rejects a score
sent by the client, and the database checks it too). Residual likelihood and impact come as a pair
and cannot give a score above the inherent one. No "low / medium / high" bands are applied: those
thresholds are the client's decision.

Workflow: `IDENTIFIED` -> `ASSESSED` -> `TREATING` -> `ACCEPTED` / `CLOSED` (final).

- `TREATING` needs a treatment (not "accept") and a plan.
- `ACCEPTED` needs a treatment and a plan, and a residual score unless the treatment is "accept".
  It needs the `approve` permission and records who accepted and when.
- Changing the assessment of an accepted risk (scores, treatment, plan, residual) sends it back to
  `ASSESSED` and clears the approval. Other edits (a description) keep it.

## M25 DPIA

`SCHEDULED` -> `IN_PROGRESS` -> `IN_REVIEW` -> `APPROVED` (final) / `REJECTED` -> `IN_PROGRESS`.
`IN_REVIEW` needs a summary. `APPROVED` needs a summary and an outcome, the `approve` permission,
and records the approver. An approved DPIA is final: schedule a new one for the next cycle.

## Authorisation

Consultants prepare but never approve. Auditors read only. Department owners can contribute
vendors and risks they own, and have no DPIA access. Another tenant always gets 404.

## Limitations

- **No SDF periodic DPIA.** `is_sdf_periodic` is read-only and always false: setting it needs an
  approved Significant Data Fiduciary applicability result from D1's compliance engine, which does
  not exist yet. The platform does not claim SDF status.
- **Vendor contact e-mail is not stored.** The column is plain text and personal data must be
  encrypted (CLAUDE.md). It needs an encrypted column (D1 schema change). The DPIA assessor's
  name is left out for the same reason (`is_independent_assessor` is kept).
- No scheduler for DPIA re-assessment dates (`next_due_at` is stored, nothing reminds). Cut order
  allows this.
- No contract-expiry reminders. `dpa_on_file` turns false after expiry but nothing is raised.
- Risk-to-control and risk-to-evidence links are not modelled in the schema.
- The vendor questionnaire is free-form key/value. There is no GRC-approved questionnaire yet
  (due 20-21 Dec), so nothing is prescribed.
- The worker runs the vendor review job nightly (`governance-nightly`). Vendors have a screen; contracts, due-diligence assessments, owners, processing countries, risk and DPIA have none (API only).
