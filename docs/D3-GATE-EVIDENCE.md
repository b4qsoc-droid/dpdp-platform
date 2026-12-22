# D3 release-gate evidence on staging (T08, T09, T10, T12 D3 part, T02)

| Field    | Value                                                                                                                                                                  |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Run date | 22 Dec 2026                                                                                                                                                            |
| Build    | develop `529e098` (PR #14 merged). Images `dpdp-web`, `dpdp-worker`, `dpdp-migrate` built from it with `infrastructure/staging/docker-compose.staging.yml`.            |
| Where    | The staging compose stack on a developer machine (`http://localhost:3100`), not the shared staging server. Mail is captured by Mailpit; no mail leaves the machine.    |
| Data     | Synthetic only: `@example.test` addresses, `TEST-` names. No real personal data.                                                                                       |
| Driver   | `apps/web/e2e-staging/gates.spec.ts` with `apps/web/playwright.staging.config.ts` (Playwright through the real UI and API, one worker). Not part of CI or `pnpm test`. |
| Result   | 31 checks recorded: **28 PASS, 0 FAIL, 3 NOT PROVEN**. Run 3 of 3: see "How many runs" for why the earlier runs failed.                                                |
| Reviewer | D3 wrote this and ran it. It has not been independently re-run. The release owner should re-run the driver on the shared staging server (see "Re-running").            |

A PASS here means the driver ran the step against the running stack and the assertion held. It does not mean
the legal text is right (the legal owner validates that) and it does not cover the shared staging server.

## Summary by gate

| Gate                               | Result                                                                |
| ---------------------------------- | --------------------------------------------------------------------- |
| T08 Governance                     | PASS on 4 of 5 parts; the D2-initiated erasure hold is **NOT PROVEN** |
| T09 Breach                         | PASS on all 6 parts                                                   |
| T10 Readiness                      | PASS on all parts (expiry, rejection, separation of duties, infected) |
| T12 D3 part (journey to readiness) | PASS on 5 of 6; "report lists the evidence items" is **NOT PROVEN**   |
| T02 on staging (second tenant)     | PASS on 4 of 5; the worker cross-tenant probe is **NOT PROVEN**       |

## Results

Screenshots are in `docs/screenshots/d3-gates/`. They show only synthetic workspace names and `@example.test`
addresses (checked by eye before committing; see "Screenshots").

### Setup (S1): PASS

Tenant Alpha (client admin and privacy officer, both with MFA) and tenant Bravo (client admin). A synthetic
catalogue `TEST-FW` was imported and published by a super admin. Shortcut, stated plainly: the super admin's
staff role was granted by SQL (what the runbook's `db:grant-staff` does), and one consent purpose was inserted
by SQL because D2's purposes screen is not in develop.

### T08 Governance

| ID     | What was checked                                                               | Result         | Evidence                                                                                                                                                                                                                                                                                                                                         |
| ------ | ------------------------------------------------------------------------------ | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| T08.1  | An inventory asset links to a RoPA record                                      | PASS           | RoPA record saved from the UI; the stored link row ties it to the asset. `t08-1-ropa-linked-to-asset.png`                                                                                                                                                                                                                                        |
| T08.2a | A retention rule with a 30-day review is created and approved                  | PASS           | Rule approved from the UI. **Setup shortcut:** `approved_at` moved back 40 days by SQL so the review is due (a real rule would take 30 days).                                                                                                                                                                                                    |
| T08.2  | The nightly job creates a review task                                          | PASS           | Job `governance-nightly` was enqueued by name into the staging worker (not waited for at its 01:30 UTC cron). It created one OPEN task "Review retention rule: …" and one `retention_rule.review_due` audit row; the erasure-task count did not change, nothing was deleted. `t08-2-retention-review-created.png`                                |
| T08.3  | A legal hold blocks erasure (D3-created task)                                  | PASS           | A task created while a hold was active was `BLOCKED_BY_HOLD`: the screen shows the alert and no Approve button; an API approve answered HTTP 200 with the status still `BLOCKED_BY_HOLD` (by design). After releasing the hold and "Check legal holds again" it could be approved. The platform deleted nothing. `t08-3-hold-blocks-erasure.png` |
| T08.3b | A legal hold blocks an erasure started by a D2 rights request                  | **NOT PROVEN** | Pending hand-off. D2's PR #12 is not merged and develop has no consumer for `privacy_request.erasure_approved`, so approving a D2 erasure request creates no D3 task today. The D3 side (a task with `source=PRIVACY_REQUEST` and a subject hold) is covered by unit tests only. To be re-run when `fix/d3-erasure-handoff` lands.               |
| T08.4  | Each processor task closes with its own evidence, and the evidence is retained | PASS           | Two processor tasks each closed with a different accepted evidence item. The parent was refused while they were open (422 `processor_tasks_open`) and completed afterwards. After a reload the evidence is still on each task and still `ACCEPTED` in the database. `t08-4-processor-tasks-closed.png`                                           |

### T09 Breach

| ID    | What was checked                                           | Result | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----- | ---------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T09.1 | Awareness time is recorded                                 | PASS   | `aware_at` is stored exactly as entered; the report deadline is `aware_at` + 72 h; the page shows the time left. `t09-1-breach-clock.png`                                                                                                                                                                                                                                                                                          |
| T09.2 | The immediate-notice task exists                           | PASS   | Created with the incident: "Assess CERT-In applicability for this incident", "Send the detailed breach report and record delivery proof", "Send the immediate breach notice and record delivery proof".                                                                                                                                                                                                                            |
| T09.3 | The 24 h and 6 h reminders fire and carry no personal data | PASS   | Two incidents were made with the report due in about 24 h and in about 6 h. The deadline-scan job (`governance-deadline-scan`) was enqueued by name into the worker. Mailpit received "A breach report task is due within a day" and "… within hours". The mails were checked for incident titles, workspace name, user names and addresses: none present; each carries a category and a link only. `t09-3-incident-in-window.png` |
| T09.4 | Delivery proof is recorded                                 | PASS   | Both Board notices could be marked SENT only with a send time and a delivery-proof reference. **Limit:** the proof is a text reference. No file can be uploaded as proof in Phase 1.                                                                                                                                                                                                                                               |
| T09.5 | The close gate needs the CERT-In assessment                | PASS   | Close was refused before the notices; refused again with both notices sent with proof but no CERT-In assessment; accepted only after the assessment was recorded. `t09-5-close-refused.png`, `t09-5-closed-after-cert-in.png`                                                                                                                                                                                                      |
| T09.6 | A Board extension is audited                               | PASS   | One `incident.extension_recorded` audit row, metadata holds ids and enums only (no reference text); the row also appears in the audit-trail CSV export. `t09-6-board-extension.png`                                                                                                                                                                                                                                                |

The reminders are mail captured by Mailpit on the staging stack. Delivery through a real mail provider was not
tested.

### T10 Readiness

| ID     | What was checked                                                       | Result | Evidence                                                                                                                                                                                                                                                                                                                                      |
| ------ | ---------------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T10.0  | Two controls become VERIFIED through real evidence                     | PASS   | Files uploaded in the UI, scanned by ClamAV through the worker ("Scanned: clean"), accepted by the privacy officer (not the uploader), controls submitted by the admin and verified by the officer. Readiness 2 of 4 applicable, 50%. `t10-0-readiness-two-verified.png`                                                                      |
| T10.3  | Separation of duties                                                   | PASS   | The submitting admin was refused with 409 `verifier_must_differ`, with and without the self-verification confirmation (the workspace has two approvers); the page disables the button. The uploader was refused 403 `separation_of_duties` on reviewing their own evidence. `t10-3-submitter-cannot-verify.png`                               |
| T10.1a | An evidence item is expired                                            | PASS   | **Setup shortcut:** `evidence.expires_at` set one day in the past by SQL, because no screen can set a past expiry (approval needs a future date).                                                                                                                                                                                             |
| T10.1  | Expired evidence takes the control out of verified and readiness falls | PASS   | After the nightly job: verified 2 → 1, score 50% → 25%. The control is stored `IN_REVIEW` with an `evidence.invalidated` audit event; the other control stayed VERIFIED. The readiness figure already excluded the lapsed item when read right after the date change, before the job stored the new state. `t10-1-readiness-after-expiry.png` |
| T10.2  | A rejected item does the same                                          | PASS   | Revoking an accepted item (API, status REJECTED): verified 1 → 0, score 25% → 0%, control `IN_REVIEW`. `t10-2-readiness-after-rejection.png`                                                                                                                                                                                                  |
| T10.7  | An infected file cannot be approved or downloaded                      | PASS   | The scanner test string (built at run time from three parts, never stored in the repo) was flagged "Scanned: infected"; download refused with HTTP 409. `t10-7-infected-file.png`                                                                                                                                                             |

### T12 (D3 part): new tenant to an evidence-backed readiness report

New synthetic tenant Charlie.

| ID    | What was checked                                                 | Result         | Evidence                                                                                                                                                                                                               |
| ----- | ---------------------------------------------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T12.1 | Sign-up, e-mail confirmation, MFA, terms, workspace, DPA, invite | PASS           | Done through the UI with the confirmation mail read from Mailpit; the privacy officer was invited by e-mail and accepted with MFA.                                                                                     |
| T12.2 | Inventory asset and RoPA record; RoPA export                     | PASS           | The CSV export holds this tenant's record only and no e-mail address. `t12-2-ropa.png`                                                                                                                                 |
| T12.3 | Evidence upload, scan, review, approval                          | PASS           | Pending scan, then scanned clean by the worker (ClamAV), then accepted by a second person; the admin can then download it through a signed link. `t12-3-evidence-pending-scan.png`, `t12-3-evidence-scanned-clean.png` |
| T12.4 | Readiness reflects the verified control                          | PASS           | 1 verified of 4 applicable, 25%. `t12-4-readiness.png`                                                                                                                                                                 |
| T12.5 | Readiness PDF is generated and matches its stored snapshot       | PASS           | The downloaded PDF's SHA-256 equals the stored snapshot's; the readiness result behind it counts the one control backed by accepted, scanned evidence. `t12-5-readiness-report.png`                                    |
| T12.6 | The report lists the evidence items                              | **NOT PROVEN** | The PDF text could not be read on this machine (no PDF tooling). The report builder source has no evidence section (see Findings, item 2), so this is expected not to hold. This is not a pass.                        |

### T02 on staging: a second tenant gets 404

Bravo was signed in and given Alpha's object ids (read through Alpha's own API).

| ID    | What was checked                                   | Result         | Evidence                                                                                                                                                                                                                                                 |
| ----- | -------------------------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T02.1 | Objects                                            | PASS           | Bravo gets 404 on Alpha's asset, RoPA record, retention rule, vendor, erasure task, incident and evidence item, with the same code as a random id; Alpha gets 200. Incident sub-resources 404. PATCH and an erasure approval from Bravo: 404, no change. |
| T02.2 | Lists                                              | PASS           | Seven governance lists, each read twice as Bravo (plain, and with Alpha's tenant id, cursor and object ids in the filters): nothing of Alpha's appears.                                                                                                  |
| T02.3 | File URLs                                          | PASS           | Evidence download as Bravo: 404, same as a random id. As Alpha: 200 with a short-lived signed link. The link is a bearer link for its lifetime (about 5 minutes) and is only given to a member of the owning workspace.                                  |
| T02.4 | Exports and reports                                | PASS           | Bravo's RoPA CSV holds nothing of Alpha's; Bravo's report list does not show Alpha's; Alpha's report id and its download are 404 for Bravo.                                                                                                              |
| T02.5 | A running worker job does not touch another tenant | **NOT PROVEN** | Covered by the worker unit and integration tests. On staging the nightly job ran once and Alpha (the intended tenant) changed, but no deliberate cross-tenant probe of a running job was made.                                                           |

## How many runs

The driver was run three times against the same stack. Runs 1 and 2 had failures, and none was a product defect:

- **Run 1:** the browser could not reach the object store (`host.docker.internal` resolved to a LAN address while the port was published on localhost only), so uploads and report downloads failed and many later checks cascaded. T08.3 also asserted that an API approve is refused with a 4xx, which was wrong: by design it answers 200 and leaves the task blocked.
- **Run 2:** one remaining failure was a wrong button label in the driver ("Check holds again" instead of "Check legal holds again"), and T10.1 compared the readiness before and after against the wrong baseline.
- **Run 3:** all checks above. The figures in this document are from run 3.

## Findings

1. **Delivery proof is text only.** A breach notice records a reference (for example a receipt number). A file cannot be attached as proof in Phase 1.
2. **Reports do not list evidence items.** The readiness and control reports show each control's status (a verified control whose evidence lapsed is shown as expired), but no report lists the evidence items themselves. It is a D1 report item; D3 does not build it before the 24 Dec freeze (D3 known limitations, item 9). `docs/RELEASE_GATES.md` T10.6 recorded the gap with a stale reason ("the evidence module is not built"); the reason is corrected in this PR.
3. **Several module documents were out of date** (no worker, no scheduler, no UI, scanner off, evidence not built): `docs/M22-RETENTION-LEGAL-HOLDS.md`, `docs/M23-M26-ERASURE-BREACH.md`, `docs/M24-M25-VENDORS-RISK-DPIA.md`, `docs/M29-M38-EVIDENCE.md`, `docs/M30-M21-M39-AUDIT-MAPPING.md`, `docs/D3-GOVERNANCE-SCREENS.md` and `docs/UAT_GUIDE.md`. Corrected in this PR (docs only) against the code and the staging run.
4. **A legal hold with no system chosen covers the whole workspace.** This is intended: `findBlockingHolds` treats a hold with no target as workspace-wide, and two tests assert it. The hold form's "Scope description" is free text for people and does not narrow it, and the form does not warn about it. T08.3 used such a hold and it blocked a task that named no system. Documented in the workflows guide.
5. **The RoPA screen cannot move a record out of Draft.** The page says so itself. Approval is available through the API only.
6. **The RoPA builder asks for the purpose id**, not a name, until D2's purposes screen is in develop.
7. **There is no downloadable CSV template** for the inventory import. The guide lists the columns.

## Setup shortcuts and what they mean

| Shortcut                                                  | Why                                              | Effect on the verdict                                               |
| --------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------- |
| Staff role granted by SQL                                 | The runbook does this with `db:grant-staff` too  | None                                                                |
| One consent purpose inserted by SQL                       | D2's purposes screen is not in develop           | RoPA save is tested; purpose creation is D2's                       |
| `retention_rules.approved_at` moved back 40 days          | A real review takes the full interval            | The nightly job's decision logic is proven, not the passage of time |
| `evidence.expires_at` set in the past                     | No screen can set a past expiry                  | Same: the expiry job and its effects are proven                     |
| Jobs enqueued by name instead of waiting for their cron   | Crons run at 01:30 UTC and hourly                | The job code is proven; the cron schedule is not exercised          |
| Object store published on localhost, browser host mapping | The local machine, not the shared staging server | None on the product; a shared server needs its own pass             |

## Screenshots

The 19 files in `docs/screenshots/d3-gates/` were viewed before committing. Seven were checked closely (`t10-3`, `t09-6`, `t12-3-evidence-scanned-clean`, `t12-2`, `t08-3`, `t12-5`, `t10-7`) and show only `TEST-` names, synthetic user names and `@example.test` addresses. The other twelve use the same page header and `TEST-` content but were not checked closely; the owner reviews them before sign-off:

`t08-1-ropa-linked-to-asset`, `t08-2-retention-review-created`, `t08-4-processor-tasks-closed`, `t09-1-breach-clock`, `t09-3-incident-in-window`, `t09-5-close-refused`, `t09-5-closed-after-cert-in`, `t10-0-readiness-two-verified`, `t10-1-readiness-after-expiry`, `t10-2-readiness-after-rejection`, `t12-3-evidence-pending-scan`, `t12-4-readiness` (all `.png`).

## Re-running

```powershell
# staging stack up (docs/RUNBOOK.md section 2), .env.staging in infrastructure/staging
$env:STAGING_URL = 'http://localhost:3100'
# only when the object store is published on localhost (local run):
$env:STAGING_OVERRIDE = '<path to a compose override publishing objectstore, postgres and redis on 127.0.0.1>'
cd apps/web
pnpm exec playwright test -c playwright.staging.config.ts
```

The driver writes its verdicts to `apps/web/e2e-staging/results.jsonl` (ignored by git) and screenshots to
`docs/screenshots/d3-gates/`. It creates new synthetic tenants on every run. Run it only against a staging stack
you can throw away.

## Still to do on this gate

- T08.3b: re-run with a D2-initiated erasure once PR #12 and the hand-off (`fix/d3-erasure-handoff`) are merged.
- T12.6 and T02.5: need a PDF text extractor and a deliberate cross-tenant job probe; not done.
- The shared staging server has not been run. The handover on 26 Dec with Yash should repeat this driver there.
