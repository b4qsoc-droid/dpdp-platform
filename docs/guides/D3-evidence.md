# Guide: evidence (upload, scan, review, expiry)

For client administrators and privacy officers. It describes what the platform does in Phase 1.
Whether a piece of evidence is enough for a control is your decision, not the platform's.

Where: **Governance → Evidence** (add) and **Governance → Evidence review** (decide). A control's page shows the
evidence linked to it and its status.

## 1. Upload

1. Open **Evidence → add evidence**. Give it a clear name, say what it covers (its scope), when it was
   collected, and link it to one or more controls.
2. Attach a file (optional: an item without a file can be approved straight away).
3. The file goes to a quarantine area first, not to the place where it is kept.

**Do not upload real personal data unless the evidence needs it.** Prefer redacted documents.

## 2. The scan

Every uploaded file is checked for malware before anyone can approve or download it.

- It shows **Pending scan** until the scanner has checked it. If no scanner is running in your environment it
  stays pending; you can still reject it.
- **Scanned: clean** moves it on to review.
- **Scanned: infected** means the file was deleted and cannot be approved or downloaded. Upload a clean file.

The scan checks for malware only. It does not check that the evidence is correct or relevant.

## 3. Review

A reviewer decides: **Approve** (with a rationale and a valid-until date in the future) or **Reject** (with a
rationale).

**Separation of duties:**

- **You cannot review evidence you added yourself.** A second person must decide.
- **The person who submitted a control for review cannot verify it** while the workspace has two or more client
  admins or privacy officers. In a workspace with only one, they may, after ticking a confirmation; this is
  recorded as self-verification.
- A control cannot reach **Verified** without accepted evidence, and cannot be created as Verified.
- Approving evidence and verifying a control need the approve permission, which the platform checks on the
  server for every request.

Every decision is recorded with who made it, when and why, and the history cannot be edited.

## 4. Expiry and rejection

Approved evidence counts toward its controls **until its valid-until date**.

- When the date passes, a nightly job marks the evidence expired. Any **Verified** control that relied on it
  goes back to **In review**, the change is audited, and the **readiness score falls**. A report shows such a
  control as expired.
- **Rejecting** evidence that was already accepted does the same straight away.
- Re-upload or renew the evidence and have it reviewed again to restore the control.

## 5. Download

Download uses a short-lived signed link (valid for a few minutes) given only to members of your workspace.
Treat a copied link as a password until it expires.

## What is manual or missing in Phase 1

- Past expiry dates cannot be set on screen; renewal is a new review.
- Reports show control status but do not list the evidence items.

See [D3 known limitations](D3-privacy-workflows.md#d3-known-limitations) for the full list.
