# Events: outbox catalogue and envelope

| Field   | Value                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Status  | v1 contract. Producers are built by the owning module. D1 emits `tenant.created`, `invitation.*`, `tenant.suspended`, `tenant.reactivated`, `subscription.changed` and `support_access.*` today; D2 emits `notice.published`, `consent.granted`, `consent.declined` and `consent.withdrawn`; the rest do not emit yet. The relay and the notification consumer are built (`apps/worker`); webhook delivery is not. |
| Schemas | `docs/openapi.yaml` → `components.schemas.*Event` and the top-level `webhooks` section                                                                                                                                                                                                                                                                                                                             |
| Types   | `@dpdp/shared-types` (`EventType`, `EVENT_TYPES`, `EventEnvelope<T>`, `EVENT_VERSIONS`)                                                                                                                                                                                                                                                                                                                            |
| Checks  | `packages/shared-types/test/contracts.test.ts` keeps this file, the spec and the types in sync                                                                                                                                                                                                                                                                                                                     |

## 1. Why an outbox

State changes and their events are written **in the same database transaction**
(`outbox_events`, decision D-09). A worker publishes committed rows to BullMQ and to signed
webhooks. So:

- an event is never sent for a change that rolled back;
- an event is never lost because a queue or webhook receiver was down (retries, dead-letter);
- delivery is **at least once**. Receivers de-duplicate on `id`.

## 2. Envelope

Every event, internal or delivered by webhook, has this shape:

```json
{
  "id": "0190d1c0-…",
  "type": "consent.withdrawn",
  "version": 1,
  "tenant_id": "0190d1c0-…",
  "occurred_at": "2027-01-04T09:15:02.123Z",
  "actor": { "type": "DATA_PRINCIPAL", "id": null },
  "subject_ref": "0190d1c0-…",
  "data": {}
}
```

| Field         | Meaning                                                                                                                                                                                                    |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`          | `outbox_events.id` (UUIDv7). Stable across retries: use it for de-duplication.                                                                                                                             |
| `type`        | One of the types in §4.                                                                                                                                                                                    |
| `version`     | Schema version of `data` for this type (`EVENT_VERSIONS`). Additive changes keep the version. Removing or renaming a field, or changing its meaning, needs a new version.                                  |
| `tenant_id`   | Tenant that owns the event. Set from the producing context, never from input. A webhook endpoint only receives its own tenant's events.                                                                    |
| `occurred_at` | UTC time of the state change (not delivery time).                                                                                                                                                          |
| `actor`       | `{ type, id }`. `type` is one of `USER`, `PLATFORM_STAFF`, `API_KEY`, `WEB_SDK`, `DATA_PRINCIPAL`, `SYSTEM`. `id` is a UUID, or null for Data Principals and the system.                                   |
| `subject_ref` | Pseudonymous Data Principal reference: `subjects.id`, which clients receive in consent receipts. **Never** an email, phone number or the client's raw identifier. Null when no Data Principal is involved. |
| `data`        | Type-specific payload: ids, statuses and counts only (§3).                                                                                                                                                 |

### Storage mapping

| Envelope field | `outbox_events` column / payload key             |
| -------------- | ------------------------------------------------ |
| `id`           | `id`                                             |
| `type`         | `event_type`                                     |
| `tenant_id`    | `tenant_id`                                      |
| `occurred_at`  | `occurred_at`                                    |
| `version`      | `payload.version`                                |
| `actor`        | `payload.actor`                                  |
| `subject_ref`  | `payload.subject_ref`                            |
| `data`         | `payload.data`                                   |
| (routing)      | `aggregate_type`, `aggregate_id` (not delivered) |

## 3. Rules for producers

1. Write the outbox row in the same `withTenant` transaction as the state change. Never publish
   to BullMQ or call a webhook directly from a request.
2. `data` holds identifiers, enum values, timestamps and counts. No names, contact details, free
   text, notes, evidence content or document text. Receivers that need details call the API
   with their own credentials, so authorisation is checked again.
3. Use `EVENT_VERSIONS[type]` for `version`. Changing a schema needs a PR that updates
   `docs/openapi.yaml`, regenerates `@dpdp/shared-types` and updates this file.
4. Events are tenant data. Workers process them with `withTenantJob(payload, …)`.

## 4. Catalogue (v1)

`Webhook` = may be delivered to client webhook endpoints that subscribe to it. Internal-only
events drive workers and notifications.

| Type                               | Ver | Owner | Trigger                                                                                                                     | `subject_ref` | `data`                                                                                                                                                                                            | Webhook   |
| ---------------------------------- | --- | ----- | --------------------------------------------------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `consent.granted`                  | 1   | D2    | Consent event with decision GRANTED is recorded                                                                             | subject       | `consent_event_id`, `purpose_id`, `purpose_version_id`, `notice_version_id`, `application_id`                                                                                                     | yes       |
| `consent.declined`                 | 1   | D2    | Consent event with decision DECLINED is recorded                                                                            | subject       | same as `consent.granted`                                                                                                                                                                         | yes       |
| `consent.withdrawn`                | 1   | D2    | Withdrawal recorded (`POST /consent/withdraw`, privacy centre, API)                                                         | subject       | same as `consent.granted`                                                                                                                                                                         | yes       |
| `notice.published`                 | 1   | D2    | A notice version is published (immutable afterwards). **Emitted** by `POST /notices/{id}/publish`, same transaction         | null          | `notice_id`, `notice_version_id`, `locale`                                                                                                                                                        | yes       |
| `privacy_request.created`          | 1   | D2    | A verified rights request is opened                                                                                         | subject       | `case_id`, `case_type`, `due_at`                                                                                                                                                                  | yes       |
| `privacy_request.status_changed`   | 1   | D2    | A guarded state transition of a rights request                                                                              | subject       | `case_id`, `from_status`, `to_status`                                                                                                                                                             | yes       |
| `privacy_request.erasure_approved` | 1   | D2    | Staff approve the action on an ERASURE request. Hand-off to D3 (M23); D2 writes none of D3's tables                         | subject       | `case_id`, `case_type` (`ERASURE`), `subject_id`                                                                                                                                                  | no        |
| `grievance.created`                | 1   | D2    | A grievance is opened                                                                                                       | subject       | `case_id`, `case_type`, `due_at`                                                                                                                                                                  | yes       |
| `grievance.status_changed`         | 1   | D2    | A guarded state transition of a grievance                                                                                   | subject       | `case_id`, `from_status`, `to_status`                                                                                                                                                             | yes       |
| `incident.created`                 | 1   | D3    | An incident / personal data breach record is opened                                                                         | null          | `incident_id`, `severity`                                                                                                                                                                         | no        |
| `deletion_task.completed`          | 1   | D3    | A retention or erasure deletion task finishes                                                                               | null          | `deletion_task_id`, `records_deleted`                                                                                                                                                             | no        |
| `membership.revoked`               | 1   | D1    | A workspace membership is revoked                                                                                           | null          | `membership_id`, `role`                                                                                                                                                                           | no        |
| `report.requested`                 | 1   | D1    | A report job is requested (the worker starts generating it on this event)                                                   | null          | `report_id`, `report_type` (`READINESS`, `CONTROLS_REGISTER`, `TASKS`, `AUDIT_TRAIL`, or for a document export (M28) `DOCUMENT_PDF` / `DOCUMENT_MARKDOWN`), `format` (`PDF`, `CSV` or `MARKDOWN`) | no        |
| `report.ready`                     | 1   | D1    | A report job has produced its file (status SUCCEEDED)                                                                       | null          | `report_id`, `job_id`                                                                                                                                                                             | no        |
| `evidence.invalidated`             | 1   | D3    | Accepted evidence expired, or an accepted item was rejected                                                                 | null          | `evidence_id`, `reason` (`EXPIRED` or `REJECTED`), `control_ids`                                                                                                                                  | no        |
| `tenant.created`                   | 1   | D1    | A workspace is provisioned (`POST /tenants`)                                                                                | null          | `tenant_id`, `membership_id`, `subscription_id`, `plan_id`, `default_controls_seeded`                                                                                                             | no        |
| `invitation.created`               | 1   | D1    | A workspace invitation is issued (`POST /users/invite`)                                                                     | null          | `invitation_id`, `role`, `expires_at`                                                                                                                                                             | no        |
| `invitation.accepted`              | 1   | D1    | An invitee accepts and a membership is created or re-activated                                                              | null          | `invitation_id`, `membership_id`, `role`                                                                                                                                                          | no        |
| `invitation.revoked`               | 1   | D1    | An invitation is revoked by an admin or replaced by a newer one                                                             | null          | `invitation_id`, `role`, `reason` (`REVOKED_BY_ADMIN` \| `REPLACED`)                                                                                                                              | no        |
| `tenant.suspended`                 | 1   | D1    | Super Admin suspends a workspace                                                                                            | null          | `tenant_id`, `previous_status`, `reason_category`                                                                                                                                                 | no        |
| `tenant.reactivated`               | 1   | D1    | Super Admin reactivates a suspended workspace                                                                               | null          | `tenant_id`, `restored_status`                                                                                                                                                                    | no        |
| `subscription.changed`             | 1   | D1    | Super Admin activates a plan, extends a trial, sets/removes an entitlement override                                         | null          | `change` (`PLAN_ACTIVATED` \| `TRIAL_EXTENDED` \| `OVERRIDE_SET` \| `OVERRIDE_REMOVED`), `subscription_id`, `plan_id`, `feature_key` (null where not applicable)                                  | no        |
| `support_access.requested`         | 1   | D1    | Platform staff request time-bound access to a workspace                                                                     | null          | `grant_id`, `requested_duration_minutes`                                                                                                                                                          | no        |
| `support_access.approved`          | 1   | D1    | A client admin approves a request                                                                                           | null          | `grant_id`, `allow_write`, `expires_at`                                                                                                                                                           | no        |
| `support_access.denied`            | 1   | D1    | A client admin denies a request                                                                                             | null          | `grant_id`                                                                                                                                                                                        | no        |
| `support_access.revoked`           | 1   | D1    | A client admin revokes a live grant                                                                                         | null          | `grant_id`                                                                                                                                                                                        | no        |
| `assessment.started`               | 1   | D1    | A tenant starts an assessment pinned to an approved catalogue version                                                       | null          | `assessment_id`, `catalogue_version_id`, `version`, `control_count`                                                                                                                               | no        |
| `control.status_changed`           | 1   | D1    | A control's status changes, or an approver confirms or withdraws a not-applicable                                           | null          | `control_id`, `assessment_id`, `from_status`, `to_status`, `from_applicability`, `to_applicability`                                                                                               | no        |
| `task.status_changed`              | 1   | D1    | A task's status changes (including reopen)                                                                                  | null          | `task_id`, `from_status`, `to_status`                                                                                                                                                             | no        |
| `readiness.snapshot_created`       | 1   | D1    | A readiness snapshot is stored (`POST /readiness/snapshot`)                                                                 | null          | `snapshot_id`, `assessment_id`, `catalogue_version_id`, `score_percent`, `open_mandatory_count`, `ready_for_final_assessment`                                                                     | no        |
| `webhook.test`                     | 1   | D2    | A CLIENT_ADMIN or PRIVACY_OFFICER presses "send test" (`POST /webhooks/{id}/test`); that endpoint only, not by subscription | null          | `endpoint_id`                                                                                                                                                                                     | test only |
| `webhook.redelivery_requested`     | 1   | D2    | An admin or privacy officer redelivers (`POST /webhooks/deliveries/{id}/redeliver`). The worker queues a new attempt        | null          | `endpoint_id`, `event_id` (the original event)                                                                                                                                                    | no        |

The M01/M03 events (`tenant.suspended`, `tenant.reactivated`, `subscription.changed`, `support_access.*`)
are internal too. Their `data` is ids, enum values and a timestamp: never the suspension reason (only its
`reason_category`, a fixed enum), a plan
note, an override reason, the staff member's reason text or any name. When platform staff cause the
event (suspend, reactivate, subscription change, support request) the actor is `PLATFORM_STAFF` and the
row is written through `app_platform_outbox()`; when a tenant admin decides a support request the actor
is that `USER`.

The compliance events (`assessment.started`, `control.status_changed`, `task.status_changed`,
`readiness.snapshot_created`; M27, M36, M37, M40) are internal. `data` is ids, enum values, counts and the
score only: never a rationale, a reason, a gap description, a task title or any catalogue text. The
reason and rationale for a change live on the control's status event row. Re-deriving controls after an
answer changes writes status events but no outbox rows (one answer can touch hundreds of controls).
No notification is sent for them yet (docs/events.md section 7 lists who is told what).

`tenant.created` and `invitation.*` are internal (M02 onboarding). `data` carries ids, enum values, a
count and an ISO timestamp only: never the invitee's email, the tenant name or the slug. The
workspace's first outbox row is `tenant.created`; its audit twin is the `tenant.created` audit event.

The catalogue reflects the blueprint's P0 flows (consent capture and withdrawal, T05 "signed
webhook retried safely"; rights and grievance cases; retention and erasure; incidents; reports).
It does not set any statutory deadline. Deadlines are configured from the GRC-approved
catalogue and travel as `due_at`.

### Rights and grievance event rules (D2, M15/M16)

- `privacy_request.created`: portal (actor `DATA_PRINCIPAL`) or staff intake (actor `USER`); `grievance.created` likewise (`POST /grievances`). `due_at` is
  `null` until the tenant sets `tenant_profiles.rights_response_days`; no period is assumed.
  `grievance.created` carries `due_at` = received + `grievance_sla_days` (1 to 90).
- `*.status_changed` is written in the same transaction as every guarded action. `escalate` and
  reassignment keep the status, so `from_status` equals `to_status`; the case event history says which.
  The hourly worker job writes escalations with actor `SYSTEM`.
- `privacy_request.erasure_approved` is the hand-off to D3's erasure workflow (M23). The consumer reads
  the request through the API or its own tables with its own authorisation. Erasure is NOT executed by D2.
- `data` holds ids and enums only. Request details, requester contact, refusal reasons, responses and
  nominee data never appear in an event.

### Consent event rules (D2)

- `subject_ref` is `subjects.id`, derived from an HMAC of the client's identifier. The raw
  identifier is never in an event, the ledger or a log.
- The ledger stores only an HMAC of the client's `Idempotency-Key`. A retry returns the first
  receipt and writes no second event or outbox row.
- `consent.withdrawn` is written in the same transaction as the ledger row. `POST
/processing/validate` returns `DENY` from that commit onward; processor actions are queued from
  the outbox event.
- **Emitted** by `POST /consent/events` (one row per decision), `POST /consent/withdraw` and the approved legacy import (one row per imported event, `notice_version_id` null), in the same transaction as the ledger row. `actor` is the credential's: `WEB_SDK` (id = application), `API_KEY` (id = key) or `USER` (the approving admin, for imports). Webhook delivery is described in section 5.
- Nonces for `POST /consent/events` are single-use, held in Redis with a TTL equal to the SDK token
  lifetime. A reused nonce returns 409.

## 5. Webhook delivery

Built in M32 (D2: `packages/webhooks` for the endpoint API, the SSRF guard and signing; `apps/worker/src/webhooks.ts`
for delivery). Customer-facing verification steps: `docs/webhooks.md`.

- **Who gets what.** When the relay dispatches an event whose type is a `Webhook: yes` row, the event
  consumer creates one delivery per `ACTIVE` endpoint of that tenant that subscribes to the type and, if the
  endpoint is tied to an application, whose `data.application_id` matches. `webhook.test` goes to one
  endpoint only. Everything else is never sent.
- **Idempotent.** One delivery series per (event id, endpoint): the first attempt row is unique on
  `(tenant, endpoint, event, attempt)` and the delivery job id is derived from the same triple. Delivery is
  at-least-once (a crash after the receiver answered and before the result was stored sends again), so
  receivers de-duplicate on `X-DPDP-Event-Id`.
- **HTTPS only.** Private, loopback, link-local, carrier-grade NAT, metadata (169.254.169.254), multicast,
  documentation and their IPv6 equivalents are refused, when the endpoint is created and again before every
  attempt (DNS rebinding). The request connects to the address that passed the check.
- **Request.** `POST` of the envelope as JSON (`id`, `type`, `version`, `tenant_id`, `occurred_at`, `actor`,
  `subject_ref`, `data`; the same shape as the OpenAPI event schemas). Headers: `X-DPDP-Event-Id` (the
  envelope `id`), `X-DPDP-Event-Type`, `X-DPDP-Timestamp` (unix seconds, set on every attempt) and
  `X-DPDP-Signature: v1=<hex HMAC-SHA-256(secret, "<timestamp>.<body>")>`. 10 s timeout; redirects are not
  followed (a 3xx is a final failure); at most 1 KB of the response text is kept for diagnostics.
- **Rotation.** `POST /webhooks/{id}/rotate-secret` returns the new secret once. For 24 hours the old secret
  also signs: the header then carries two `v1=` values, comma separated, newest first. After that only the
  new one.
- **Retries.** Network errors, 408, 429 and 5xx are retried with exponential backoff and ±20 % jitter:
  8 attempts, gaps of about 30 s, 2 min, 10 min, 30 min, 2 h, 6 h and 14 h (about 22 h 40 min in all).
  `Retry-After` (seconds or a date) is honoured as a minimum, capped at 24 h. Any other 4xx, a 3xx, a blocked
  address or a disabled endpoint is a final `FAILED`. When the 8th attempt fails the delivery is
  `DEAD_LETTERED`. Each attempt is a row in `webhook_deliveries` (`PENDING` -> `SUCCEEDED`, `RETRYING`,
  `FAILED` or `DEAD_LETTERED`).
- **Redelivery.** Starts a fresh series (attempt numbers continue, the retry budget restarts).
- **Failure counter.** `consecutive_failures` is raised once per delivery that ends `FAILED` or
  `DEAD_LETTERED` and reset by any success. At 50 the endpoint becomes `DISABLED` and every active
  CLIENT_ADMIN gets an in-app and email notification. A person re-enables it with `PATCH`.
- Receivers must treat `consent.withdrawn` as authoritative and stop processing for that purpose
  (blueprint: "verify consent revocation at client").

## 6. Outbox relay and notification consumer (`apps/worker`)

Built in M33. Start it with `pnpm worker:start` (needs Postgres, Redis and, for email, SMTP/Mailpit).

1. **Relay.** Every second (configurable) a pass claims up to 100 undispatched events with
   `FOR UPDATE SKIP LOCKED` through `app_outbox_claim()` (a `SECURITY DEFINER` function that returns
   ids only; the payload is never read outside a tenant context). Each event is added to the BullMQ
   queue `outbox-events` with **the event id as the job id**, and `app_outbox_resolve(…,'dispatched')`
   runs in the same transaction, so two relays never hold the same row and a crash between the add and
   the commit only repeats an add that BullMQ ignores. Each event therefore enters the queue once.
2. **Retry and dead-letter.** A failed publish records a machine code in `last_error`, increments
   `attempts` and sets `next_attempt_at` (1 s, 2 s, 4 s, … capped at 5 min). After 8 attempts the row gets
   `dead_lettered_at` and is ignored by the relay; it needs an operator. `last_error` columns accept
   only `[a-z0-9_]{1,64}` (CHECK), never message text.
3. **Consumer.** Jobs on `outbox-events` run `withTenantJob(systemJobPayload(tenantId), …)`, read the
   payload and map the event to notifications (§7). BullMQ retries a job 5 times with exponential
   backoff; the consumer is idempotent (notification `dedupe_key`), so at-least-once delivery cannot
   create a second notification. Events of a CLOSED tenant are dropped, not retried.
4. **job_runs.** Every job is recorded in `job_runs` (queue, name, job id, status, attempts, ids only).

## 7. Who is notified (M33)

| Event                                                 | Recipients                               | Channels      | Template                                                  |
| ----------------------------------------------------- | ---------------------------------------- | ------------- | --------------------------------------------------------- |
| `tenant.created`                                      | the creator                              | IN_APP, EMAIL | `workspace_ready`                                         |
| `invitation.created`                                  | CLIENT_ADMINs other than the inviter     | IN_APP        | `invitation_issued`                                       |
| `support_access.requested`                            | CLIENT_ADMINs                            | IN_APP, EMAIL | `support_access_requested`                                |
| `support_access.approved`                             | the requesting staff member              | EMAIL         | `support_access_approved`                                 |
| `tenant.suspended`                                    | CLIENT_ADMINs                            | IN_APP, EMAIL | `workspace_suspended_<category>`                          |
| `tenant.reactivated`                                  | CLIENT_ADMINs                            | IN_APP, EMAIL | `workspace_reactivated`                                   |
| trial ends within 3 days (daily scan)                 | CLIENT_ADMINs                            | IN_APP, EMAIL | `trial_ending`                                            |
| webhook endpoint disabled after 50 failures           | CLIENT_ADMINs                            | IN_APP, EMAIL | `webhook_endpoint_disabled`                               |
| support request lapses within 6 h (daily scan)        | CLIENT_ADMINs                            | IN_APP, EMAIL | `support_request_lapsing`                                 |
| document review date within 14 days (daily scan, M28) | the document's owner, else CLIENT_ADMINs | IN_APP, EMAIL | `document_review_due` (once per document and review date) |
| D3 governance reminders (below)                       | CLIENT_ADMINs, PRIVACY_OFFICERs          | IN_APP, EMAIL | see below                                                 |

**D3 governance reminders** are not outbox events: the scan finds open items (ids, kind and date only) and
creates one notification per recipient and channel. Templates: `breach_initial_notice` (immediate notice
task still open, daily), `breach_report_due_24h` and `breach_report_due_6h` (detailed report task due in
about 24 h or 6 h; an hourly scan, once per incident and stage), `retention_review_due`,
`vendor_review_due` and `finding_remediation_overdue` (daily). The text names a category and links to the workspace home (the register screens do not exist yet; the
register link comes with them); it never names an incident, vendor, rule or finding. A report that is already overdue is not
reminded again: the task itself shows as overdue.

The invitee's own email is not sent from the worker: the single-use token is only known to the request
that creates the invitation, which sends it (M02). Other events produce no notification.

A suspension notice names only the operator's `reason_category` (BILLING, SECURITY, COMPLIANCE,
CUSTOMER_REQUEST or OTHER) through one fixed template per category; the free-text reason is never in the
event, the notification or the email. A suspended workspace's members can still read their inbox.

Email content is fixed per template: no workspace name, no person's name or address, no reason text. Links
point only at `APP_BASE_URL`. The recipient address is read at send time through
`app_notification_email()` (active member of the current tenant, or the staff member holding a grant
there) and is never stored in a job, a delivery row or a log. Delivery history lives on the
`notifications` row: `status`, `attempts`, `last_error` (code) and `sent_at`.

## 8. Worker consumers added in M34, T10 and the scan queue

The consumer of `outbox-events` does more than notify. Each handler runs in its own tenant transaction and is
idempotent.

| Event                              | Handler                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `report.requested`                 | Adds one job to the `reports` queue (job id = report id, so a repeat is ignored). The `reports` worker builds the content in a transaction, renders it (PDF: server-side HTML in headless Chromium with JavaScript off and every network request blocked; CSV: text), uploads it to the private reports bucket, then stores the file record and SHA-256 on `report_snapshots` and emits `report.ready`. A failure stores a machine `error_code` and the status `FAILED`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `evidence.invalidated`             | Every named control that is still `VERIFIED` moves to `EXPIRED` (reason `EXPIRED`) or `IN_REVIEW` (reason `REJECTED`) with a `control_status_events` row (actor `SYSTEM`, note `evidence_expired` / `evidence_rejected`) and a `control.status_changed` event. Readiness is then recomputed and stored as a system snapshot for each affected assessment. Controls D3 already moved are left alone and still get the snapshot. A repeated delivery stores no second snapshot (keyed by the event id).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `privacy_request.erasure_approved` | Creates one D3 erasure task for the approved request, through D3's own service (`createErasure`, source `PRIVACY_REQUEST`, `privacy_request_id`, the pseudonymous `subject_id`), so legal holds, approval and processor tasks apply as for any task. The tenant is the outbox row's, never the event body's. The request must exist in that tenant, be an erasure request about that subject (or about none: `subject_id` is null for a staff-intake request with no consent subject, and then the request's subject must be null too) and be approved (`ACTION_APPROVED`, `RESPONDED` or `CLOSED`). Idempotent: one parent task per request (unique `(tenant_id, source, source_request_id)`), so a redelivery finds the task. Fails closed: an unresolved, mismatched or unapproved request creates nothing and fails the job with a code (`invalid_event`, `request_not_found`, `request_mismatch`, `request_not_approved`, `subject_not_found`), recorded in `job_runs` and logged with ids only. **It never deletes anything.** |

`file.uploaded` is **not** an event. Uploads are found by a sweep: the `files` queue runs
`app_pending_file_scans()` every 30 s, lists uploads whose `scan_status` is `PENDING` (or `ERROR` for more
than 10 minutes) with ids only, scans each object in the quarantine bucket with ClamAV and reports
`CLEAN`, `INFECTED` or `ERROR` through the `ScanResultRecorder` interface (D3's `recordScanResult`). Nothing a
request does has to remember to enqueue a scan, so a lost message cannot leave a file unscanned.

Report generation writes these audit actions (ids and enum values only): `report.requested`,
`report.generated`, `report.failed`, `report.download_link_issued`; the scan queue writes `file.quarantined`
when a file is infected.
