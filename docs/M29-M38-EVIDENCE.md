# M29 Evidence and M38 Evidence review (D3)

| Field  | Value                                                                                                                                                  |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Status | Service, routes, contracts, expiry job and tests done. Served by `apps/web` with screens (`docs/D3-GOVERNANCE-SCREENS.md`).                            |
| Code   | `packages/governance/src/evidence/`, `src/storage/`                                                                                                    |
| Tables | `file_objects`, `evidence`, `evidence_links`, `evidence_reviews` (no schema change). Also writes `controls`, `control_status_events`, `outbox_events`. |
| API    | `docs/openapi.yaml` tag `governance`: `/evidence/uploads`, `/evidence`, `/evidence/{id}`, `/links`, `/review`, `/download`                             |
| Event  | `evidence.invalidated` (new, internal, `docs/events.md`)                                                                                               |
| Tests  | `packages/governance/test/evidence*.test.ts`, `file-type.test.ts` (one test runs against the real local S3)                                            |

## Upload flow (quarantine first)

1. `POST /evidence/uploads` with `file_name`, `size_bytes`, `sha256`. Allowed: pdf, png, jpg, docx,
   xlsx, pptx, csv, txt, up to 25 MB. The server registers a `file_objects` row in the **quarantine**
   bucket (`t/{tenantId}/evidence/{uuid}`, `scan_status PENDING`) and returns a signed PUT URL
   (5 minutes). Size and content type are part of the signature.
2. The client PUTs the bytes with the headers returned.
3. `POST /evidence` with `file_object_id` verifies on the server: the object exists, the size
   matches, the content (magic bytes) matches the extension, and the SHA-256 matches. Otherwise the
   object is deleted and the request is refused (`422 file_rejected`). Only **your own**, unused
   upload of this workspace can be attached.
4. A scanner reports the result through `recordScanResult`: `CLEAN` moves the object to the
   evidence bucket, `INFECTED` deletes it, `ERROR` leaves it in quarantine.
5. `GET /evidence/{id}/download` returns a 5-minute signed URL, only for a `CLEAN` file, after the
   permission check. Every download is audited.

Other evidence types: `URL` (http/https), `SYSTEM_RECORD`, `ATTESTATION`. They get a SHA-256 of
their descriptive content as a fingerprint. Provenance (hash, file, type, collection date,
submitter) is immutable (database trigger).

Each item has a source, a collection date, a scope, an optional expiry, and links to controls,
tasks or findings.

## Review (M38)

`POST /evidence/{id}/review` needs the `approve` permission (privacy officer, client admin; not
consultants, auditors or department owners).

- **The reviewer must differ from the submitter**: refused in the service (`403
separation_of_duties`) and by a database trigger.
- A rationale is required for approve and reject.
- **Approving** needs a file that was scanned `CLEAN`. `valid_until` becomes the evidence expiry and
  must be in the future.
- **Rejecting** ends the review. Rejecting an `ACCEPTED` item revokes it.

## Expiry and invalidation

`runEvidenceExpiryJob(tenantJobPayload(ctx))` is the nightly job (queue `reminders`, one job per
tenant). It sets `ACCEPTED` evidence past its expiry to `EXPIRED`. Whenever evidence stops counting
(expiry, or a revoked approval) the linked controls that were `VERIFIED` go back to `IN_REVIEW`,
a `control_status_events` row is written, and an `evidence.invalidated` outbox event carries
`evidence_id`, `reason` and `control_ids` for D1's readiness engine (T10). Repeat runs do nothing.

## Limitations

- **The scanner depends on the environment.** The worker's `files` queue calls `recordScanResult` when `FILE_SCANNER=clamav` (tested with the fake scanner and real ClamAV; staged on 22 Dec in `docs/D3-GATE-EVIDENCE.md`). `.env.example` sets `FILE_SCANNER=off` and the staging compose defaults to `clamav`. With `off` an uploaded file stays `PENDING` and cannot be approved or downloaded. Evidence without a
  file (URL, attestation, system record) works either way.
- `runEvidenceExpiryJob` runs nightly in the worker (`governance-nightly`, job `evidence-expiry`); staged in `docs/D3-GATE-EVIDENCE.md` (T10.1). The readiness reports do not list evidence items (RELEASE_GATES T10.6).
- A control goes back to review when **any** linked evidence is invalidated, even if other valid
  evidence remains. This is the conservative direction. Readiness (D1) decides what counts.
- `evidence_links` can target a control, task or finding only. The blueprint also lists cases and
  vendors: a vendor contract can point at evidence (`vendor_contracts.evidence_id`), and incident
  actions too, but there is no generic link to them. See the proposal, section 6.
- Files that are started but never attached stay in quarantine as orphans. A cleanup job is needed.
- The attach step hashes the file inside the request. At 25 MB this is acceptable, but it holds a
  database transaction open for that time.
- The review `rationale` is free text that may contain personal data. It is stored in
  `evidence_reviews`, not in audit rows or events.
- Served by `apps/web`; screens for upload, list and review exist. The browser PUT needs the bucket CORS
  rule and the CSP `connect-src` entry described in `docs/D3-GOVERNANCE-SCREENS.md`.
- Signed URL validity is `S3_SIGNED_URL_TTL_SECONDS` (default 300, allowed 30 to 900).
