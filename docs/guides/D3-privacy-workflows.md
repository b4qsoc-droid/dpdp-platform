# Guide: privacy workflows (retention, legal holds, erasure, breach, vendors, audits)

For client administrators and privacy officers. It describes what the platform does in Phase 1 and what stays
manual. It is not legal advice. The platform records your decisions and your deadlines; it does not decide
what the law requires, and it deletes and sends nothing itself.

Where: **Governance** and its tabs: Retention, Erasure, Breach, Vendors, Audits.

## 1. Retention

A retention rule names a trigger, **its own legal basis** (you supply it), a retention period and/or a review
interval, and optionally an advance-notice period. No period is built in: your legal owner decides each rule.

1. **Retention → add a rule**, then **approve** it (privacy officer or client admin). Changing an approved
   rule's content clears the approval so the new wording is approved again.
2. If the rule has a **review interval**, a nightly job creates one open **review task** when the review is
   due: "Review retention rule: …". Complete it when your team has reviewed the rule.

**Manual in Phase 1:** the platform never deletes data and never creates deletion tasks from a rule on its own;
deleting data is done in your own systems. Editing or switching off a rule and recording a periodic review have
no screen yet.

## 2. Legal holds

A legal hold stops erasure while it is active. **Retention → New legal hold.** Give a name and reason, and
either choose the system it covers or describe the scope.

> **Important, and intended:** a hold with no system chosen covers **the whole workspace**, and blocks every
> erasure task until it is released. The "Scope description" is a note for people; it does not narrow what the
> platform blocks. The form does not warn you about this, so choose the system when you mean one system.

Release a hold from the same page (it asks first; releasing needs a privacy officer or client admin). Released
holds stay on record. Holds are never deleted.

**Manual in Phase 1:** a hold on a data principal (a person's pseudonymous id) or on a RoPA record cannot be
created on screen.

## 3. Erasure

An erasure task tracks the work of deleting data that is no longer needed. **Erasure → New erasure task**
(source "Manual" or from a retention review).

- **A task created while a hold covers it is blocked.** It shows "Blocked by a legal hold". After you release
  the hold, use **Check legal holds again**; the task returns to review.
- An approver approves it. Where the task requires **advance notice**, record the notice before it proceeds.
- **Processor tasks:** for each vendor you registered as a data processor, add a task. Each processor task is
  closed with **its own confirmation evidence**. The parent task cannot be completed while any processor task
  is open.
- Complete the task by recording that the data was deleted and attaching accepted confirmation evidence.
  The evidence stays attached to the task afterwards.

**Manual in Phase 1:** the deletion itself happens in your systems; the platform tracks and evidences it.
Erasure requests that data principals raise in the privacy portal do **not** create a task here yet (see known
limitations).

## 4. Breach

**Breach → Report an incident.** Enter a title, severity, when it was detected and **when you became aware**.
Do not put personal data in the title or description.

- **The 72-hour clock.** The platform sets the report deadline to 72 hours after the awareness time you
  entered, and shows the time left or overdue. It records the deadline; it does not decide whether a report is
  legally required.
- **Tasks** are created with the incident: assess CERT-In applicability, send the immediate breach notice and
  record delivery proof, send the detailed report and record delivery proof.
- **Reminders** go by e-mail to your client admins and privacy officers when the report is due within a day
  and again when it is due within hours. The e-mails carry a category and a link only: no incident title,
  names or addresses.
- **CERT-In:** a person records whether CERT-In reporting applies. The incident **cannot be closed** until that
  is recorded, and until the notices have been marked as sent with proof.
- **Board extension:** if the Board grants more time, record the new deadline with **the Board's reference and a
  reason**. The change is audited.
- **Notices and reports:** add a draft, approve it, then mark it sent with the time and a **delivery-proof
  reference**.

**Manual in Phase 1:** nothing is sent for you. You send the notice or report outside the platform and record
what you did. Delivery proof is a text reference (for example a receipt number): a file cannot be attached. The
affected data elements and the containment, investigation and remediation actions have no screen yet.

## 5. Vendors

**Vendors → Add a vendor.** Change its status (activate, review, offboard; offboarding asks first). Register a
vendor as a **data processor** if it should get a processor task during erasure. A nightly job raises review
reminders for vendors.

**Manual in Phase 1:** contracts, due-diligence assessments, owners and processing countries are not on screen.
Keep those in your own records.

## 6. Audits and findings

**Audits → Plan an audit.** Move it Planned → Fieldwork → Reporting, and close it (a role that may approve
confirms; closed is final). Add **findings** with a severity, an owner, a due date and a plan, and move them
through remediation, retest and close. Accepting a finding's risk needs a remediation plan. An auditor
assigned to an audit sees only that audit and its findings, read-only.

**Manual in Phase 1:** an audit's title, type, scope and dates cannot be edited on screen; linking a finding to
a control or to evidence is not on screen. Department owners do not see the Governance screens.

## D3 known limitations

This is the single list the release checklist links to. Each item is something the platform does **not** do
today. None is presented as working.

1. **Vendor contracts and due diligence.** Not on screen; the vendor list shows the fields the API returns.
2. **Holds on a data principal or a RoPA record.** Not offered on screen. A hold with no system chosen covers
   the whole workspace by design, and the hold form does not say so.
3. **Case engine not shared.** The decision (Option A, 21 Dec 2026) keeps one shared state-machine library, with
   rights requests, grievances, breach and erasure each in their own tables and statuses. There is no common
   "cases" list or API.
4. **Data-level retention.** Rules are recorded and reviewed; the platform applies no retention period, deletes
   no data and creates no deletion task from a rule. Deletion happens in the client's own systems.
5. **Data discovery (M18) is off.** The platform does not scan systems or classify data automatically.
6. **Erasure requests from the privacy centre.** Until the hand-off from the privacy centre is merged, an
   approved erasure request there creates no task in D3: create it manually from **Erasure**. Once it is merged,
   a privacy-centre erasure request that is approved with no resolved subject is not handed to D3. The job fails
   with a code, and staff must create the erasure task manually.
7. **Breach delivery proof is text only**, and nothing is sent to the Board or anyone else by the platform.
8. **RoPA:** a record cannot be moved out of Draft on screen (API only), and the builder asks for the purpose
   id. There is no downloadable inventory CSV template and no import dry run.
9. **Reports do not list evidence items.** The readiness and control reports show each control's status (a
   verified control whose evidence has lapsed shows as expired), not the evidence behind it. This is a D1 report
   item; D3 does not build it before the 24 Dec freeze.
10. **Department owners** see no Governance screens.
11. **Breach, retention and audit gaps on screen:** the affected data elements and breach actions log entries,
    editing or switching off a retention rule, recording a periodic retention review, and editing an audit's
    title, type, scope or dates are API only.
12. **Evidence:** a file stays pending until the malware scanner has checked it, and where no scanner is
    running it stays pending. No screen can set an expiry date in the past.
13. **Module documents** were brought up to date on 22 Dec after the staging run; a later change to a screen or
    job may make one stale again. Check the code when in doubt.
14. **Staging evidence is from a local stack.** The gates in `docs/D3-GATE-EVIDENCE.md` ran on a developer
    machine; the shared staging server and a real mail provider are not yet covered.
