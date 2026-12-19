# M34 reports, M06 dashboard and the upload scan queue

What was built, how it fits together, and what it does **not** do yet. Contracts are in `docs/openapi.yaml`
(`/reports`, `/reports/{id}`, `/dashboard`); events are in `docs/events.md` (`report.requested`,
`report.ready`, `evidence.invalidated`).

## 1. Reports (M34)

| Type (`type`)       | Format | Content                                                                                   | Who may request                        |
| ------------------- | ------ | ----------------------------------------------------------------------------------------- | -------------------------------------- |
| `READINESS`         | PDF    | `ReadinessResult` figures, blockers, limitations, catalogue version                       | CLIENT_ADMIN, PRIVACY_OFFICER, AUDITOR |
| `CONTROLS_REGISTER` | CSV    | one row per control of the assessment (status, applicability, owner, review/expiry dates) | same                                   |
| `TASKS`             | CSV    | one row per task                                                                          | same                                   |
| `AUDIT_TRAIL`       | CSV    | audit events in a required UTC date range (at most 366 days, at most 100 000 rows)        | **CLIENT_ADMIN, AUDITOR only**         |

Flow: `POST /reports` writes a `report_snapshots` row (`QUEUED`) and a `report.requested` outbox event in one
transaction and returns **202** with the job id → the outbox relay → the worker's `reports` queue (job id =
report id, so a redelivery is one job) → `processReportJob`:

1. `beginReport` (transaction): marks the job `RUNNING` and reads what the report needs, under RLS.
2. Render with **no database transaction open**: CSV bytes, or HTML → PDF in headless Chromium
   (`playwright-core`; JavaScript off, every network request aborted, CSP `default-src 'none'`).
3. Upload to the private reports bucket (`t/{tenant}/reports/{id}.{csv|pdf}`).
4. `completeReport` (transaction): `file_objects` row, SHA-256 of the stored bytes, `SUCCEEDED`, audit
   `report.generated`, outbox `report.ready`.

A failure stores a machine `error_code` (`no_assessment`, `export_too_large`, `storage_unavailable`,
`render_failed`, …) and never a stack trace. `GET /reports/{id}` returns status and, once `SUCCEEDED`, a
**signed download URL** (default 300 s, `S3_SIGNED_URL_TTL_SECONDS`, 30–900) that downloads as an attachment.
Every URL issued writes an audit event `report.download_link_issued`.

Every report states the workspace, `generated_at` (UTC) and the catalogue version; readiness reports also carry
"Readiness score, not a legal opinion". A report contains only what the requesting role can already see: the
audit trail is limited to CLIENT_ADMIN/AUDITOR (others do not see those rows in the list, nor get them by id),
and IP/user-agent hashes are not exported.

Snapshots are evidence: the database refuses to change or delete a `SUCCEEDED` snapshot (trigger
`trg_report_snapshots_guard`), and the request fields never change. At most 5 reports per workspace may wait
or run at once (`too_many_reports_in_progress`).

**CSV safety.** Text cells that start with `= + - @ TAB CR` get a leading `'` (spreadsheet formula
injection). Files start with a UTF-8 BOM and use CRLF. Each file begins with metadata lines (report, workspace,
generated at, catalogue version) followed by the header row.

### Running it

- The worker starts the `reports` worker only when the `S3_*` variables are set.
- PDF needs a Chromium: `pnpm exec playwright-core install chromium`, or set `PDF_CHROMIUM_PATH` to an
  installed Chrome/Chromium. Without it, a PDF job fails with `render_failed`; CSV reports are unaffected.
- The web app needs the same `S3_*` variables to issue links; without them `GET /reports/{id}` answers 503
  `storage_unavailable` instead of failing.

## 2. Dashboard (M06)

`GET /api/v1/dashboard` is read-only (no audit rows, no events, no snapshots written). Any active member may
call it; **each section is then checked on its own** against the role and plan, exactly as the page behind it
would be. A section without figures is `null` and `unavailable.<section>` says why:
`NOT_PERMITTED`, `NOT_IN_PLAN` or `NO_ASSESSMENT`. There are no zeros standing in for "nothing assessed".

Sections: readiness (score, label, counts, first 5 blockers), tasks (open = OPEN/IN_PROGRESS/BLOCKED, overdue,
due within 7 days), control counts by effective status, active members, pending (unexpired) invitations,
subscription incl. trial end. A DEPARTMENT_OWNER sees only tasks assigned to them and controls they own, and no
readiness score (it is assessment-wide).

A control that is `VERIFIED` but whose accepted evidence has lapsed (or that has none) counts as `EXPIRED`, the
same rule the readiness score uses. So a freshly seeded `VERIFIED` control without evidence shows as Expired.

## 3. Upload malware scan (files queue)

```
sweep (every FILE_SCAN_INTERVAL_MS) → app_pending_file_scans() (ids only, SECURITY DEFINER)
  → per-file job (job id = file id) → stream the object from the quarantine bucket
  → scanner (ClamAV INSTREAM over TCP) → verdict → ScanResultRecorder
```

- `FILE_SCANNER=off|clamav` (default `off`). **`main.ts` refuses to start with `off` when `NODE_ENV=production`.**
- ClamAV: `docker compose --profile scan up -d clamav` (about 3 GB RAM, downloads signatures on first start),
  `CLAMAV_HOST`, `CLAMAV_PORT` (host port `CLAMAV_HOST_PORT`, 13310 locally; 3310 inside compose).
- `INFECTED` → the quarantined object is deleted and `file.quarantined` is audited (ids and enums only).
  Scanner unreachable or timing out → the job fails with `scanner_unavailable` and the file **stays unscanned**
  (it is never treated as clean); the sweep retries.
- The worker talks to `ScanResultRecorder`, a small interface; `main.ts` plugs in `governanceScanRecorder`, which calls D3's
  `recordScanResult(db, ctx, storage, fileObjectId, result, now)` (CLEAN moves the object to the evidence bucket and
  makes the evidence approvable; INFECTED deletes it). Tests use `FakeScanner` (content markers
  `FAKE-SCANNER-INFECTED`, `FAKE-SCANNER-ERROR`); `clamav-live.test.ts` runs the EICAR string through real ClamAV and the
  governance recorder when a daemon is up.

> **Before any live (non-synthetic) data is accepted, a real ClamAV daemon must be running and
> `FILE_SCANNER=clamav` must be set.** The fake scanner only exists for tests and development.

## 4. `evidence.invalidated` → readiness (C3)

The worker consumes `evidence.invalidated` from the outbox. For every control named in the event that is
`VERIFIED`: it moves to `EXPIRED` (reason `EXPIRED`) or `IN_REVIEW` (reason `REJECTED`), with a
`control_status_events` row (actor SYSTEM, note `evidence_expired`/`evidence_rejected`) and a
`control.status_changed` event. Then a system readiness snapshot is written per affected, non-archived
assessment (`details.trigger_event_id` = the outbox event id, so a redelivery does not write a second one).
Controls that were already moved by the evidence module are left alone but still get the new snapshot.

## 5. Limitations and guesses

- The scan recorder is D3's `recordScanResult` (see §3). The real `EvidencePort` adapter and `createGovernanceRoutes`
  are D3's work.
- Real ClamAV was exercised only as noted in the hand-over report; CI has no daemon.
- `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` are pinned to 3.1192.0, the newest release that already
  satisfies pnpm's `minimumReleaseAge` (1440 minutes; 3.1193.0 was younger). No `@aws-sdk/*` exclusion is needed:
  the lockfile was resolved with `minimumReleaseAgeStrict`, and every `@aws-sdk/*` version in it is older than 24 h.
- A department owner may update findings they own (D3 findings sit under the `audits` module) but has no `read`
  grant on `audits`; the update works only per object, so a handler must pass the finding's owner to `can()`.
  No findings handler exists on this branch (D3 builds it).
- The audit-trail export reads the tenant's own `audit_events` only (not platform audit), page by page by
  sequence number, and stops with `export_too_large` above 100 000 rows.
- PDF layout is plain on purpose; branding/wording is for the GRC owner.
