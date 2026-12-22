# M22 Retention and legal holds (D3)

| Field  | Value                                                                                                                                                                        |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status | Service, routes, contracts, review scheduler and tests done. Served by `apps/web` with screens (`docs/D3-GOVERNANCE-P1-SCREENS.md`); the worker runs the review job nightly. |
| Code   | `packages/governance/src/retention/`                                                                                                                                         |
| Tables | `retention_rules`, `legal_holds`, plus `tasks` (D1) for review tasks. No schema change.                                                                                      |
| API    | `docs/openapi.yaml` tag `governance`: `/retention`, `/retention/{id}`, `/approve`, `/review`, `/legal-holds`, `/legal-holds/{id}`, `/release`                                |
| Tests  | `packages/governance/test/retention.test.ts`                                                                                                                                 |

## Retention rules

A rule names its trigger, its **own legal basis** (required), an optional period, an optional review
interval and the Rule 8(2) advance-notice flag. **No statutory period is built in**: Rule 8(3) and
sector laws set specific minimums, so each client records and the legal owner approves each rule.
The platform never applies one blanket deletion period.

Rules (`422 validation_failed` with `details.errors[] = { field, code }`):

- at least one of `retention_period_days` or `review_interval_days`;
- `advance_notice_hours` is required when `requires_advance_notice` is true and not allowed otherwise.

Approval needs the `approve` permission. **Changing the content of an approved rule clears the
approval** (the legal owner approves the new wording). Switching a rule on or off keeps it.

## Review scheduler (review tasks only)

`runRetentionReviewJob(tenantJobPayload(ctx))` is the nightly job (queue `reminders`, one job per
tenant). For each approved, active rule with a review interval, the review is due one interval
after the last completed review (or after approval). If it is due and no review task is open, the
job creates **one OPEN task** (`source_type = retention_rule`) and an audit event. That is all it
does: **it never deletes data and never creates deletion tasks.**

`POST /retention/{id}/review` records a review by completing the open task (or logging a completed
one). The review history is the task history.

## Legal holds

A hold has a reason and a scope: a pseudonymous subject, a data asset, a processing activity, or a
written description. A hold with no target covers the whole workspace. Releasing needs the
`approve` permission and keeps history (who, when). Holds are never deleted.

`findBlockingHolds(db, { subjectId?, dataAssetId?, processingActivityId? })` returns the ACTIVE
holds that cover a scope. **M23 erasure must call it and refuse to delete while it returns any**
(release gate T08). Released holds and other tenants' holds never block.

## Authorisation

RBAC module key: `retention` for retention rules, legal holds and erasure (plan feature `module.retention`). A
department owner holds no `retention` grant at all.

Creating a rule or a hold declares the `update` action, not `create`: at module level a department
owner only holds `create`, and rules and holds are legal-owner decisions. So department owners are
refused on every route here, consultants can prepare but cannot approve or release, and auditors
can read only. (Classification create uses `update` for the same reason.)

## Limitations

- **The scheduler reminds about rule reviews only.** Phase 1 has no data-level timestamps (when a
  record was collected or last used), so the platform cannot say which records are past their
  period. Erasure work is created by a person (M23), not by the scheduler.
- The worker's nightly `governance-nightly` job runs `runRetentionReviewJob` once per tenant per UTC day, and the daily reminder scan tells client admins and privacy officers about an open review task. Staging evidence: `docs/D3-GATE-EVIDENCE.md` (T08.2).
- Review tasks are unassigned (a rule has no owner column). A person picks them up from the task list.
- Review history lives in `tasks` (D1's table). If tasks are archived, the history goes with them.
- A hold's `reason` is free text. It must not contain personal data. It is stored in `legal_holds`,
  never in audit rows.
- Legal-hold wording and what counts as a valid hold are the legal owner's decision.
- Served by `apps/web`; screens: `docs/D3-GOVERNANCE-P1-SCREENS.md`. Editing or switching off a rule, recording a periodic review, and holds on a subject or RoPA record have no screen (API only). A hold with no target covers the whole workspace by design (see `findBlockingHolds`).
