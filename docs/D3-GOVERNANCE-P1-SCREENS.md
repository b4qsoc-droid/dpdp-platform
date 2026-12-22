# D3 P1 screens: breach, retention and holds, erasure, vendors, audit findings

| Field   | Value                                                                                                                                                                                                                                                              |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Modules | M26 breach, M22 retention and legal holds, M23 erasure, M24 vendors, M30 audits and findings                                                                                                                                                                       |
| Routes  | `/governance/breach`, `/governance/breach/[id]`, `/governance/retention`, `/governance/erasure`, `/governance/vendors`, `/governance/audits`                                                                                                                       |
| Code    | `apps/web/src/app/(app)/governance/{breach,retention,erasure,vendors,audits}/**`, `components/governance/action-button.tsx`, labels in `lib/governance-labels.ts`                                                                                                  |
| Tests   | `apps/web/e2e/governance-p1.spec.ts` (8 tests: one journey per screen, the overdue clock, a scoped auditor)                                                                                                                                                        |
| Shots   | `docs/screenshots/25-…` to `29-…` (`pnpm e2e:screenshots`)                                                                                                                                                                                                         |
| Status  | Branch `feature/privacy-ops-p1`, built on `feature/privacy-ops-ui`. **Minimal screens**: they follow the P0 patterns (server components read through `lib/api`, small client components act through `lib/client-api`, `@dpdp/ui`). No new `packages/ui` component. |

No screen decides access. The API does; each screen shows or hides a control from the role's grant and shows
the API's own sentence for 401, 403, 404, 409 and 422 (a 422 also names the fields it points at, never the
values).

## What each screen does

- **Breach (M26).** Report an incident (title, severity, detected at, **aware at**, optional estimate and
  description: no personal data). The detail page shows the **72-hour clock**: the deadline the API returns
  (`effective_report_due_at`, which is `aware_at` + 72 h, or the Board extension when one is recorded) and the
  time left or overdue, refreshed every 30 seconds in the browser. Next-step buttons follow the state machine
  (the API checks them again); ruling out a breach needs a reason. A person records the **CERT-In assessment**
  (yes or no and notes); the incident cannot close without it. Notices and reports: add a draft, approve it,
  mark it sent with a send time and **delivery proof**. A Board extension needs the Board's reference and a reason.
  Closing is refused until the CERT-In assessment is recorded and a detailed report to the Board has been sent,
  and the screen shows the refusal.
- **Retention and legal holds (M22).** Add a retention rule (name, trigger, period or review interval, legal
  basis, the Rule 8(2) advance-notice option) and approve it. Add a legal hold (name, reason, a system or a scope
  description) and release it (asks first).
- **Erasure (M23).** Add a manual or retention-review task; approve, start, complete (records deleted and
  accepted confirmation evidence), fail or cancel with a reason, reopen a failed task, record the advance notice,
  re-check legal holds. A task blocked by a hold says so.
- **Vendors (M24).** Add a vendor; change its status (activate, review, offboard; offboarding asks first).
- **Audits and findings (M30).** Plan an audit, add a finding (audit, severity, owner, due date, plan), move it
  through remediation, retest and close; a scoped auditor sees only their audits and findings, read-only.

## Limitations

- **Breach.** The affected data elements are not on the screen yet; the API has them (the actions log below is read-only). The clock is the server's deadline compared with the browser's time; the
  platform does not decide whether a report is legally required, and none of the wording restates a statute.
  Nothing is sent to the Board or anyone else: the platform records what you did and the proof you received.
- **Breach actions log.** The incident page ends with a read-only timeline of the recorded actions and of notices once approved or sent (a draft has no time of its own). Recording a containment, investigation, remediation or note action has no screen yet (API only). The log orders by each entry's own time, so a notice whose sent time was recorded earlier appears before later actions.
- **Retention.** Editing or deactivating a rule, and recording a periodic review, have no screen yet. A legal hold
  covers a system or a free-text scope; holds on a data principal (`subject_id`) or a RoPA record are not offered
  (D2's subject ids are not served yet).
- **Erasure.** Tasks can be created as manual or from a retention rule, not from a privacy request (that is D2's
  screen). Processor sub-tasks are shown inside their parent: each has its own status, steps and closure evidence, processors are added from the vendor list (`DATA_PROCESSOR` vendors only), and the parent offers no completion while one is open (the API refuses it too). A processor task is listed from the parent's sub-task ids; there is no separate screen for one. A hold-blocked task cannot be
  tied to a system from this form (no system picker), so the block is shown but only reproducible through the API.
- **Vendors.** Contracts, due-diligence assessments, owners and processing countries are not on the screen (API
  only). The list shows the fields the API returns.
- **Audits.** An audit moves PLANNED, FIELDWORK, REPORTING (and back to FIELDWORK) from the screen, and is closed
  with a confirmation by a role that may approve; CLOSED is final. An open finding can be edited (only the changed
  fields are sent); a closed or risk-accepted finding is final and offers no edit. An audit's own title, type, scope
  and dates cannot be edited from the screen yet (API only). Accepting a finding's risk needs a remediation plan (the screen shows the
  refusal). Findings tied to an assessment or control, and linking evidence to a finding, are API only.
- **Department owners** see no Governance screens (the router refuses their unfiltered list reads), so a
  remediation owner updates findings they own through the API or a future "my findings" screen.
- **Reminders.** The six worker reminder templates (breach, retention, vendor, finding) now link to these screens
  (`apps/worker/src/templates.ts`, a D1 file; the `template-links` test still checks every link).
- The e2e suite proves each journey and the auditor's read-only view. It does not run the reminder worker.
