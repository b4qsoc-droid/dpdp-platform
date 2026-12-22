# M23 Erasure and M26 Breach (D3)

| Field  | Value                                                                                                                                                      |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status | Services, routes, contracts and tests done. Served by `apps/web` with screens (`docs/D3-GOVERNANCE-P1-SCREENS.md`); the worker sends the breach reminders. |
| Code   | `packages/governance/src/erasure/`, `src/breach/`, on top of `src/cases/` (the case engine state machine)                                                  |
| Tables | `deletion_tasks`, `incidents`, `incident_notifications`, `incident_actions`, `incident_data_elements`, plus `tasks`, `outbox_events`. No schema change.    |
| API    | `docs/openapi.yaml` tag `governance`: `/erasure` (+ 10 actions), `/incidents` (+ transitions, extension, actions, notifications)                           |
| Events | `deletion_task.completed` and `incident.created` (both already in `docs/events.md`; now produced)                                                          |
| Tests  | `packages/governance/test/erasure.test.ts`, `breach.test.ts`                                                                                               |

## How the case engine is used

Both modules take every status change from the case engine's state machine (`cases/state-machine.ts`,
types `erasure` and `breach`). The engine guards the transitions and the required facts (an approver,
a hold reference, deletion evidence, a reason). The status still lives in the existing
`deletion_tasks.status` and `incidents.status` columns (option B in the schema proposal), so no
schema change is needed. The history is in `audit_events`. A generic `case_events` history is not built
(see the proposal's decision section).

## M23 Erasure (T08)

Erasure is **manual and approval-gated**. The platform deletes nothing itself: a person deletes the
data in the system that holds it and records that here.

- **Legal holds** (M22) are checked when a task is created, re-checked on request, **at approval,
  at start and at completion**:
  - a hold that exists at creation makes the task `BLOCKED_BY_HOLD`;
  - a hold that appears before approval makes the approval result `BLOCKED_BY_HOLD`;
  - a hold that appears after approval stops `start`, and after start stops `complete`, with
    `409 blocked_by_hold` and no change of status.
  - A released hold frees the task through `recheck-holds`.
- **Advance notice (Rule 8(2))** follows the retention rule's own setting. If the rule requires it,
  the task waits in `AWAITING_ADVANCE_NOTICE`, the notice is recorded, and the task cannot start
  until the rule's own `advance_notice_hours` have passed. The code sets no period of its own.
- **Approval** needs the `approve` permission and records who and when.
- **Completion** needs usable deletion evidence (not rejected, expired or superseded), no active hold,
  and for a parent task every processor task completed. It records the operator and time, and emits
  `deletion_task.completed` with `records_deleted`.
- **Processor tasks:** one child per processor (`DATA_PROCESSOR` vendors only), blocked by the same
  holds, each with its own approval and its own evidence. The parent cannot complete before them,
  so the closure evidence of each processor is kept.
- A failed task needs a reason and can be reopened (and must be approved again). Completed and
  cancelled tasks are final.

### Hand-off from a privacy request (D2)

When a person approves the erasure action of a rights request, D2 emits `privacy_request.erasure_approved`. The worker's
event consumer (`apps/worker/src/erasure-handoff.ts`) creates **one** erasure task through `createErasure` with
source `PRIVACY_REQUEST`, `privacy_request_id` and the pseudonymous `subject_id`. It is idempotent (unique
`(tenant_id, source, source_request_id)`, set on the parent task only, so processor tasks never collide; creating the same
task through the API a second time answers `409 conflict`). Holds, approval and processor tasks then apply as for any task,
and a hold on the subject makes the task `BLOCKED_BY_HOLD`. A staff-intake request can be approved with no consent subject (`subject_id` null): the task is then created with no subject, so a subject-level hold cannot apply to it (a workspace-wide hold still does) and the erasure screen tells staff to locate the records manually. The tenant comes from the outbox row, never from the event.
An event that does not resolve to an approved erasure request of that tenant creates nothing and fails the job with a code
(see `docs/events.md` section 8). Nothing is deleted by the platform. Tasks created before this migration keep an empty
`source_request_id` and are not covered by the uniqueness rule.

## M26 Breach (T09)

- **Awareness clock:** `aware_at` starts it, must not be in the future, and **cannot be edited
  afterwards**. `detailed_report_due_at = aware_at + 72 h` (a database CHECK enforces that it never
  exceeds this).
- **On declaring an incident, in one transaction:** the incident, three tasks, the
  `incident.created` event and an audit event.
  - **Immediate notice** task, due at once.
  - **Detailed report** reminder task, due at `aware_at + 72 h` (the D1 reminders queue picks up
    tasks by due date).
  - **CERT-In assessment** task, a separate task with **no deadline set**: the CERT-In timeline is
    for the legal owner to define.
- **Board extension:** needs the `approve` permission, the Board's reference and a reason. It must end
  after the current deadline. It is audited, logged as an `EXTENSION_GRANTED` action, and moves the
  reminder task. `detailed_report_due_at` is never changed: `effective_report_due_at` shows the
  deadline that applies.
- **Notifications:** `DRAFT` -> `APPROVED` (needs text and the `approve` permission) -> `SENT` or
  `FAILED`. **`SENT` needs a send time and delivery proof** (a reference or an evidence item).
  A draft or template is never counted as a submission. Sending to the Board completes the matching
  task.
- **Determination:** ruling a breach in or out needs the `approve` permission. Ruling it out needs a
  reason, is logged as an action, and cancels the open tasks.
- **Closing a confirmed breach** needs: the CERT-In assessment recorded, every notification sent with
  proof, and the Board detailed report sent. **These are product gates, not statutory text:** the
  legal owner validates them. A closed incident takes no edits, actions or notifications.

## Authorisation

| Action                                                                 | Needs                                              |
| ---------------------------------------------------------------------- | -------------------------------------------------- |
| Report an incident, work an incident they lead                         | `create` / `update` (department owners included)   |
| Confirm or rule out a breach, close, extension, approve a notification | `approve` (privacy officer, client admin)          |
| Open, start, complete or cancel erasure                                | `update` on `ropa` (department owners **refused**) |
| Approve an erasure                                                     | `approve`                                          |

Consultants have no access to incidents. Auditors read only. Another tenant always gets 404.

## Limitations

- **Reminders:** the worker mails client admins and privacy officers about an open immediate-notice task and about the detailed report when about 24 h and 6 h are left (category and link only). Erasure task due dates raise no reminder.
- **No `case_events` table** (reverted; see the proposal's decision section): history is in audit events and the incident action log.
- A `records_deleted` count is entered by the operator. The platform cannot verify it.
- The deletion evidence only has to exist and not be rejected, expired or superseded. It does not have to
  be reviewed (`ACCEPTED`) first: reviewing it is a separate step (M38).
- Erasure approver and operator may be the same person. The spec does not require separation here.
- Notification draft text and incident descriptions are free text. They must not contain personal data
  and are never written to audit rows or events.
- The CERT-In task has no deadline and the closing gates are product rules, both for the legal owner to
  confirm. No statutory wording is built in.
- Served by `apps/web`; screens: `docs/D3-GOVERNANCE-P1-SCREENS.md`. Recording breach actions (containment, investigation, remediation) and the affected data elements have no screen (API only).
