# Guide: data inventory and the record of processing activities (RoPA)

For client administrators and privacy officers. It describes what the platform does in Phase 1. It is not legal
advice: your legal owner decides what to record and which ground applies.

Where: **Governance → Data inventory** and **Governance → RoPA**. Known limits are collected in
[D3 known limitations](D3-privacy-workflows.md#d3-known-limitations).

## 1. Data inventory

An inventory entry describes a **system that holds personal data**: its name, type, owner, hosting, storage
location and the kinds of data it holds. **Do not put personal data in an entry.** Entries are retired, never
deleted. Names are unique in your workspace.

### Import a CSV

1. Prepare a `.csv` file with a header row. There is no downloadable template yet; use these columns.
   - **Required:** `name`, `asset_type`. The type is one of `APPLICATION`, `DATABASE`, `FILE_STORE`,
     `SAAS_SERVICE`, `DEVICE`, `PAPER_RECORDS`, `OTHER`.
   - Optional: `description`, `source`, `department`, `owner_email`, `category`, `hosting_vendor`,
     `storage_location`, `hosting_country_code`, `safeguards`, `data_elements` (separate several with `;`).
     Department, owner, category, vendor and data elements must already exist in your workspace.
2. Example header and one synthetic row (the optional columns are left out):

   ```csv
   name,asset_type,hosting_country_code
   Example CRM,SAAS_SERVICE,IN
   ```

3. On the Data inventory page, choose the file and import it.

**Limits:** 1,000 rows, 20 columns, 1 MB.

**It is all or nothing.** If any row has a problem, nothing is saved and you get a list of the rows and columns
at fault (never the cell contents). Fix the file and import it again. There is no dry run: the list appears
after an attempt.

Things that make a row fail:

- a name that already exists in your workspace (match is not case-sensitive);
- a department, owner, category, vendor or data element that does not exist in your workspace, or an owner who
  is not an active member;
- a missing required column, or too many rows, columns or bytes.

An import that succeeded has already saved every row: importing the same file again fails on the duplicate
names.

### Add or retire entries one at a time

Use **New entry** on the same page. Retire an entry when the system is switched off. Other roles can read the
inventory depending on their permissions; the platform checks this on the server.

## 2. Build a RoPA record

A RoPA record describes one processing activity.

1. Open **RoPA → New record**.
2. Fill in: the lawful ground, the purpose, at least one inventory entry, and where relevant recipients,
   processors, cross-border countries, retention and an owner.
3. **Purpose:** in Phase 1 the builder asks for the purpose's id, not its name, until the consent module's
   purposes screen is available. Copy the id from where your purposes are managed.
4. **Legitimate use:** this ground needs the clause named; the platform only checks that one is given. Your
   legal owner decides which one applies. A consent ground must not carry a clause.
5. **Cross-border:** tick it only with at least one country code, and give a country only when ticked.

The save is refused, with the field named, if a rule above is not met.

### Status

A record moves Draft → In review → Approved, and can be archived. Approval needs a privacy officer or client
admin. **Editing an approved record sends it back to Draft** and clears the approval.

**Manual in Phase 1:** the RoPA screen cannot move a record out of Draft; the page says so. Approval is done
through the API. Plan for this before your first audit.

### Export

**RoPA → Export CSV** downloads a CSV of names only (no owner e-mail addresses or personal data). The export is
capped at 5,000 records; a larger register is refused, not cut off. Each export is recorded in the audit trail
with its row count. Cells beginning with `=`, `+`, `-` or `@` are prefixed so a spreadsheet does not run them.

## What the platform does not do

- It does not discover data or classify it automatically (data discovery is not available in Phase 1).
- It does not keep a separate register of cross-border transfers; countries are recorded on the record.
- It does not decide whether a ground is lawful.
