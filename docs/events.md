# Events: outbox catalogue and envelope

| Field   | Value                                                                                                                                                                                                                         |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status  | v1 contract. Producers are built by the owning module. M02 (D1) emits `tenant.created` and `invitation.*`; D2 emits `notice.published`, `consent.granted`, `consent.declined`, `consent.withdrawn`; the rest do not emit yet. |
| Schemas | `docs/openapi.yaml` → `components.schemas.*Event` and the top-level `webhooks` section                                                                                                                                        |
| Types   | `@dpdp/shared-types` (`EventType`, `EVENT_TYPES`, `EventEnvelope<T>`, `EVENT_VERSIONS`)                                                                                                                                       |
| Checks  | `packages/shared-types/test/contracts.test.ts` keeps this file, the spec and the types in sync                                                                                                                                |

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

| Type                             | Ver | Owner | Trigger                                                                                                             | `subject_ref` | `data`                                                                                        | Webhook |
| -------------------------------- | --- | ----- | ------------------------------------------------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------------- | ------- |
| `consent.granted`                | 1   | D2    | Consent event with decision GRANTED is recorded                                                                     | subject       | `consent_event_id`, `purpose_id`, `purpose_version_id`, `notice_version_id`, `application_id` | yes     |
| `consent.declined`               | 1   | D2    | Consent event with decision DECLINED is recorded                                                                    | subject       | same as `consent.granted`                                                                     | yes     |
| `consent.withdrawn`              | 1   | D2    | Withdrawal recorded (`POST /consent/withdraw`, privacy centre, API)                                                 | subject       | same as `consent.granted`                                                                     | yes     |
| `notice.published`               | 1   | D2    | A notice version is published (immutable afterwards). **Emitted** by `POST /notices/{id}/publish`, same transaction | null          | `notice_id`, `notice_version_id`, `locale`                                                    | yes     |
| `privacy_request.created`        | 1   | D2    | A verified rights request is opened                                                                                 | subject       | `case_id`, `case_type`, `due_at`                                                              | yes     |
| `privacy_request.status_changed` | 1   | D2    | A guarded state transition of a rights request                                                                      | subject       | `case_id`, `from_status`, `to_status`                                                         | yes     |
| `grievance.created`              | 1   | D2    | A grievance is opened                                                                                               | subject       | `case_id`, `case_type`, `due_at`                                                              | yes     |
| `grievance.status_changed`       | 1   | D2    | A guarded state transition of a grievance                                                                           | subject       | `case_id`, `from_status`, `to_status`                                                         | yes     |
| `incident.created`               | 1   | D3    | An incident / personal data breach record is opened                                                                 | null          | `incident_id`, `severity`                                                                     | no      |
| `deletion_task.completed`        | 1   | D3    | A retention or erasure deletion task finishes                                                                       | null          | `deletion_task_id`, `records_deleted`                                                         | no      |
| `membership.revoked`             | 1   | D1    | A workspace membership is revoked                                                                                   | null          | `membership_id`, `role`                                                                       | no      |
| `report.ready`                   | 1   | D1    | An export / report job finishes                                                                                     | null          | `report_id`, `job_id`                                                                         | no      |
| `tenant.created`                 | 1   | D1    | A workspace is provisioned (`POST /tenants`)                                                                        | null          | `tenant_id`, `membership_id`, `subscription_id`, `plan_id`, `default_controls_seeded`         | no      |
| `invitation.created`             | 1   | D1    | A workspace invitation is issued (`POST /users/invite`)                                                             | null          | `invitation_id`, `role`, `expires_at`                                                         | no      |
| `invitation.accepted`            | 1   | D1    | An invitee accepts and a membership is created or re-activated                                                      | null          | `invitation_id`, `membership_id`, `role`                                                      | no      |
| `invitation.revoked`             | 1   | D1    | An invitation is revoked by an admin or replaced by a newer one                                                     | null          | `invitation_id`, `role`, `reason` (`REVOKED_BY_ADMIN` \| `REPLACED`)                          | no      |

`tenant.created` and `invitation.*` are internal (M02 onboarding). `data` carries ids, enum values, a
count and an ISO timestamp only: never the invitee's email, the tenant name or the slug. The
workspace's first outbox row is `tenant.created`; its audit twin is the `tenant.created` audit event.

The catalogue reflects the blueprint's P0 flows (consent capture and withdrawal, T05 "signed
webhook retried safely"; rights and grievance cases; retention and erasure; incidents; reports).
It does not set any statutory deadline. Deadlines are configured from the GRC-approved
catalogue and travel as `due_at`.

### Consent event rules (D2)

- `subject_ref` is `subjects.id`, derived from an HMAC of the client's identifier. The raw
  identifier is never in an event, the ledger or a log.
- The ledger stores only an HMAC of the client's `Idempotency-Key`. A retry returns the first
  receipt and writes no second event or outbox row.
- `consent.withdrawn` is written in the same transaction as the ledger row. `POST
/processing/validate` returns `DENY` from that commit onward; processor actions are queued from
  the outbox event.
- **Emitted** by `POST /consent/events` (one row per decision), `POST /consent/withdraw` and the approved legacy import (one row per imported event, `notice_version_id` null), in the same transaction as the ledger row. `actor` is the credential's: `WEB_SDK` (id = application), `API_KEY` (id = key) or `USER` (the approving admin, for imports). Webhook delivery is not built yet; rows wait in `outbox_events`.
- Nonces for `POST /consent/events` are single-use, held in Redis with a TTL equal to the SDK token
  lifetime. A reused nonce returns 409.

## 5. Webhook delivery

- HTTPS endpoints only. Private, loopback and link-local targets are rejected (SSRF).
- Body: the envelope as JSON. Headers: `DPDP-Event-Id`, `DPDP-Event-Type`, `DPDP-Timestamp` and
  `DPDP-Signature: v1=<hex HMAC-SHA-256 of "<timestamp>.<body>">` with the endpoint's signing
  secret. Receivers reject timestamps older than 5 minutes (replay protection).
- Secret rotation: the previous secret stays valid until `previous_secret_valid_until`. During
  that window, two signatures are sent.
- Retries with exponential backoff, recorded in `webhook_deliveries`. After the final attempt the
  delivery is dead-lettered and the endpoint's `consecutive_failures` is raised.
- Receivers must treat `consent.withdrawn` as authoritative and stop processing for that purpose
  (blueprint: "verify consent revocation at client").

These delivery rules are the contract the integrations work (D1) implements. None of it is
built yet.
