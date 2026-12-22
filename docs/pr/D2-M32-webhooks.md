# D2 · M32 signed webhooks

Branch `feature/consent-sdk` → `develop`. Owner of M32: D2 (confirmed by D1, 18 Dec). D1 provides only the
outbox relay and the worker queue.

## What this adds

**API** (`packages/webhooks`, session auth, `manage` on `consent`, so CLIENT_ADMIN and PRIVACY_OFFICER; it was `manage` on
`tenant_admin`, CLIENT_ADMIN only, until the product owner's decision of 22 Dec 2026):

| Route                                      | Notes                                                                                           |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `POST /webhooks`                           | HTTPS only, SSRF-checked, event types limited to the `Webhook: yes` set. Secret returned once.  |
| `GET /webhooks`, `GET /webhooks/{id}`      | Never contain a secret.                                                                         |
| `PATCH /webhooks/{id}`                     | `description`, `event_types`, `status` (ACTIVE/DISABLED). Re-enabling resets the failure count. |
| `POST /webhooks/{id}/rotate-secret`        | New secret once; the old one keeps signing for 24 h (`previous_signing_secret_id`).             |
| `POST /webhooks/{id}/test`                 | Writes a `webhook.test` outbox event; delivered to this endpoint only.                          |
| `GET /webhooks/{id}/deliveries`            | Cursor, newest first: status, attempt, response code, duration, timestamps. No payload bodies.  |
| `POST /webhooks/deliveries/{id}/redeliver` | Writes `webhook.redelivery_requested`; the worker queues a new attempt (fresh retry budget).    |

Every change is audited (`webhook.created`, `.updated`, `.secret_rotated`, `.test_requested`,
`.redelivery_requested`; `.auto_disabled` by the worker). Audit metadata holds ids, counts and enums only.

**Delivery** (`apps/worker/src/webhooks.ts`): the outbox consumer plans one first-attempt row per matching ACTIVE
endpoint (tenant, event type, application) inside its tenant transaction; a new `webhook-delivery` queue sends each
attempt. Semantics are in `docs/events.md` section 5; the receiver's side is in `docs/webhooks.md`.

**Contract changes:** `docs/openapi.yaml` (all `/webhooks` operations now `implemented`, `x-owner: D2`, new schemas,
two new event types), `@dpdp/shared-types` regenerated, `docs/events.md` (two new events, section 5 rewritten, §7 row,
header names now `X-DPDP-*` as in the M32 brief; the old text said `DPDP-*`).

## Commits and what D1 must review

1. `feat(webhooks): contract, ...`: openapi, shared-types, events.md, `packages/webhooks`, web wiring, eslint test
   allow-list for the new package (same pattern as `packages/privacy/test/**`; no rule weakened for source files).
2. `feat(worker): signed webhook delivery (M32), needs D1 review`: **only `apps/worker`** (plus the lockfile and
   `apps/worker/package.json` for the `@dpdp/webhooks` workspace dependency). Touches D1's files:
   `events.ts` (calls `planWebhookDeliveries` in the consumer transaction and `enqueueWebhookJobs` after the commit),
   `queues.ts` (queue `webhook-delivery`, job type, options), `workers.ts` (one more Worker, optional `webhooks` deps),
   `env.ts` (`WEBHOOK_*`), `templates.ts` (`webhook_endpoint_disabled`), new `webhooks.ts`, new test.
3. Docs: this file, `docs/webhooks.md`, CLAUDE.md map row.

No schema change, no migration: `webhook_endpoints`, `webhook_deliveries` and `encrypted_credentials` already had what
is needed.

## Design decisions to confirm

- **Module/permission:** `manage` on `tenant_admin` (same grant as applications and API keys), not `integrations`.
  **Decided 22 Dec 2026 (product owner):** `manage` on `consent`, like applications and the privacy centre settings.
  D1's answer was not in the brief. `integrations` would make webhooks depend on a plan entitlement and give
  PRIVACY_OFFICER read/create. One-line change per route if D1 prefers it.
- **Failure counter** counts deliveries that end `FAILED` or `DEAD_LETTERED` (per `docs/events.md`: "after the final
  attempt ... `consecutive_failures` is raised"), not every attempt. A dead endpoint therefore takes 50 events to be
  disabled; a blip that recovers within 8 attempts never counts.
- **Test and redelivery go through the outbox**, not a queue call, because routes never publish to BullMQ
  (`docs/events.md` section 3). Hence two new event types, `webhook.test` and `webhook.redelivery_requested`.
- **Retry timing:** 8 attempts, gaps 30 s, 2 m, 10 m, 30 m, 2 h, 6 h, 14 h (about 22 h 40 min), ±20 % jitter, as delayed BullMQ
  jobs scheduled by the delivery itself. `Retry-After` is a floor, capped at 24 h.
- **Unresolvable host at delivery** is retried (DNS can recover); a blocked address, a non-https URL, any other 4xx and
  any 3xx are final.
- **Pinned connection:** the request connects to the IP that passed the check (`lookup` override), so a second lookup
  cannot rebind. TLS still validates the certificate for the host name.
- `POST /webhooks` no longer declares an `Idempotency-Key` parameter: it was in the planned spec but is not
  implemented, and I did not want the spec to promise it.

## Tests (all synthetic; DNS and receiver injected, nothing leaves the machine)

- `packages/webhooks`: SSRF address table and URL vetting (units), signature recipe incl. 5-minute window and two
  signatures, the whole endpoint API against real Better Auth + Postgres RLS (secret once and encrypted with the
  tenant context, no secret in audit/outbox/logs, every SSRF case at creation, rotation and retirement, test,
  delivery log pagination, redelivery guards, other tenant 404 on every route, PRIVACY_OFFICER/AUDITOR 403,
  unauthenticated 401), contract test (served routes = documented `/webhooks` operations, owner D2, permissions;
  subscribable list = the `Webhook: yes` rows of `events.md`).
- `apps/worker/test/webhooks.test.ts`: T05 (withdrawn delivered once, signature and headers verified; 500, 500, 200 gives
  exactly one success, same event id, three rows; replay of the outbox event adds nothing), routing (tenant, status,
  event type, application, test-only), 429 Retry-After, final 4xx/3xx, network errors to dead letter, redelivery (and
  ignored while in flight, fresh budget), auto-disable with admin notification and audit, success resets counter, SSRF at
  delivery (rebinding, metadata, loopback, IPv6, http://, unresolvable), rotation overlap (two signatures, then one),
  no secret or URL in delivery rows/job runs/notifications/queues/logs, and the real transport against a local server.

Results: see the PR description for the final CI-sequence output.

## Known limitations

- **The real transport is tested over plain HTTP** to a local server (pinned address, headers, no redirect, 1 KB cap,
  control-character stripping, timeout, refused connection). The HTTPS branch is the same call through `node:https`;
  no test presents a certificate, so certificate validation is Node's default behaviour and not asserted here.
- Delivery is **at-least-once**: a crash between the receiver's answer and the stored result sends the event again.
  Receivers de-duplicate on `X-DPDP-Event-Id` (documented).
- Retries are delayed BullMQ jobs: if Redis loses them (no persistence), the `PENDING` row stays and nothing re-queues it
  (there is no sweep). Redelivery from the log is the manual recovery.
- UI: delivered in the web UI part 1 commits (`/consent/webhooks`: list, create, rotate, disable/enable, send test, delivery log with
  redeliver). The "endpoint disabled" notification now links there.
- `consent.denied` row: **removed from `docs/events.md`** (the event is `consent.declined`), as the 19 Dec audit proposed.
- `FAILING` in the Prisma enum is unused; the API reports only ACTIVE/DISABLED.
- A tenant is not limited in how many endpoints it creates.
- The `X-DPDP-Timestamp` is not part of any stored row; the signature on a retry is made fresh.

## Decisions from the 19 Dec audit (proposed; D1 to confirm in the PR)

1. Keep `tenant_admin` + `manage` for webhook routes, consistent with applications and API keys. Superseded on 22 Dec 2026:
   `consent` + `manage` (CLIENT_ADMIN and PRIVACY_OFFICER).
2. The failure counter counts finished deliveries (FAILED / DEAD_LETTERED), not attempts, as `docs/events.md` says. Kept.
3. `consent.denied` row removed from `docs/events.md`; the event is `consent.declined`.
4. `X-DPDP-*` headers kept.
5. `POST /webhooks` has **no `Idempotency-Key`** (dropped on purpose; a retry creates a second endpoint with a new secret, which the
   admin can disable). Noted here for the PR.
6. SSRF: the deprecated IPv4-compatible range `::/96` is now blocked (`['::', 96]`, tests for `::127.0.0.1` and `::a00:1`).
