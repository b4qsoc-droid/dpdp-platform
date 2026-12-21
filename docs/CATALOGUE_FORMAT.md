# Catalogue format `dpdp-catalogue/1`

How the platform's GRC owner supplies a regulatory catalogue, and what the platform does with it. This
file describes the **shape** of the document and the rules around it. It contains no statutory text:
the example below is obviously synthetic (`TEST-REQ-1`), and engineers never write catalogue content
(CLAUDE.md rule 8). The content of a real catalogue comes from the GRC owner, who approves it.

## What a catalogue is

```
framework           e.g. a code and a name; one row per regulatory framework
 └─ catalogue version   a labelled, dated snapshot of that framework's content   (DRAFT → APPROVED → RETIRED)
     ├─ requirements        a reference, a summary, a source citation, an optional effective date
     ├─ applicability questions   what the workspace is asked (yes/no, choice, number, text)
     └─ control definitions       what a workspace must be able to show, per requirement
         ├─ mandatory flag, evidence criteria, optional Rule 6 sub-clause tag (a to g)
         └─ applies_when      an optional rule: which answers make the control apply
```

A workspace starts an assessment **pinned to one APPROVED version**. Its controls are copies of that
version's control definitions, so a later version never changes an assessment in progress.

## The document

JSON or YAML (same structure). Unknown keys are rejected (strict), so a typo cannot silently drop
content. Limits: the document is at most 2,000,000 characters; 200 questions, 2,000 requirements and
2,000 controls.

| Key                                       | Required | Notes                                                                                                                                                                                |
| ----------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `format`                                  | yes      | The literal `dpdp-catalogue/1`.                                                                                                                                                      |
| `framework.code`, `framework.name`        | yes      | `code` is the identity of the framework; it is created on first import.                                                                                                              |
| `version`                                 | yes      | Unique per framework (`.`/`_`/`-` and alphanumerics, 40 characters).                                                                                                                 |
| `legal_source_note`                       | yes      | Which sources this version reflects and when they were checked. Shown to workspaces.                                                                                                 |
| `effective_at`                            | no       | ISO 8601 date-time with offset.                                                                                                                                                      |
| `questions[]`                             | no       | `key`, `text`, optional `help_text`, `answer_type` (`BOOLEAN` `SINGLE_CHOICE` `MULTI_CHOICE` `TEXT` `NUMBER`), `options[]` (`value`, `label`: choice types only, required for them). |
| `requirements[]`                          | yes      | `reference` (unique), `title`, `summary`, `source_citation`, optional `effective_at`, `is_mandatory`.                                                                                |
| `controls[]`                              | yes      | See below.                                                                                                                                                                           |
| `controls[].code`, `title`, `description` | yes      | `code` unique in the document.                                                                                                                                                       |
| `controls[].category`                     | yes      | A free key used to group controls.                                                                                                                                                   |
| `controls[].is_mandatory`                 | no       | Default `true`. An open mandatory control blocks "ready for final assessment".                                                                                                       |
| `controls[].requirements[]`               | yes      | References of requirements in the same document (an unknown reference is an error).                                                                                                  |
| `controls[].evidence_criteria[]`          | yes      | `criterion` and `evidence_type` (`FILE` `URL` `SYSTEM_RECORD` `ATTESTATION` `SCREENSHOT`). What a reviewer looks for.                                                                |
| `controls[].rule6_clause`                 | no       | `a` to `g`: the Rule 6 safeguard sub-clause the control is grouped under (M36). The meaning of each letter is catalogue content, not code.                                           |
| `controls[].review_interval_days`         | no       | A verification lapses after this many days at most (or at the evidence's own expiry, whichever is first).                                                                            |
| `controls[].applies_when`                 | no       | The applicability rule (below). Absent: the control always applies.                                                                                                                  |

Text fields are printable text (newlines and tabs allowed, other control characters rejected).

### Applicability rules

```yaml
applies_when:
  all_of: # every condition must hold
    - { question: TEST-Q-1, equals: true }
  any_of: # at least one must hold (when both are given, both groups must hold)
    - { question: TEST-Q-3, in: [large] }
```

A condition names a `question` and gives exactly one of `equals`, `in` (a list of accepted values) or
`includes` (for `MULTI_CHOICE`: the chosen list contains the value). The importer checks that the
question exists, that it is not free text, and that the compared values fit its answer type.

Rules use three-valued logic, so a missing answer can never be read as "no":

| Result                              | Meaning                          | Control applicability                                                                                         |
| ----------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| the rule holds                      | applies                          | `APPLICABLE`                                                                                                  |
| the rule cannot hold                | an answer says it does not apply | `NOT_APPLICABLE_PROPOSED`: an approver confirms with a written rationale to make it `NOT_APPLICABLE_APPROVED` |
| an answer the rule needs is missing | not known yet                    | `UNDETERMINED`: the control stays `UNKNOWN`, counts in the readiness denominator and blocks readiness         |

Only an **approved** not-applicable leaves the readiness score. Changing an answer so the rule no longer
says "not applicable" withdraws an earlier approval (recorded in the control's history).

## Example (synthetic)

```yaml
format: dpdp-catalogue/1
framework: { code: TEST-FW, name: Synthetic framework }
version: '0.0.1-test'
legal_source_note: Synthetic test data. Not a legal source.
questions:
  - { key: TEST-Q-1, text: 'Synthetic yes/no question one?', answer_type: BOOLEAN }
  - key: TEST-Q-3
    text: 'Synthetic choice question?'
    answer_type: SINGLE_CHOICE
    options:
      - { value: small, label: Synthetic small }
      - { value: large, label: Synthetic large }
requirements:
  - reference: TEST-REQ-1
    title: Synthetic requirement one
    summary: Synthetic summary one.
    source_citation: TEST-CITE-1
controls:
  - code: TEST-CTL-1
    title: Synthetic control one
    description: Synthetic description one.
    category: TEST-CAT-A
    requirements: [TEST-REQ-1]
    evidence_criteria: [{ criterion: Synthetic criterion, evidence_type: FILE }]
    rule6_clause: a
  - code: TEST-CTL-2
    title: Synthetic control two
    description: Synthetic description two.
    category: TEST-CAT-A
    requirements: [TEST-REQ-1]
    evidence_criteria: [{ criterion: Synthetic criterion, evidence_type: ATTESTATION }]
    applies_when:
      all_of: [{ question: TEST-Q-1, equals: true }]
```

The same content as JSON is the fixture used by the tests (`packages/auth/test/support/catalogue.ts`).

## Validation

`parseCatalogueText` / `validateCatalogue` (`packages/compliance/src/format.ts`) validate with Zod and
then check what a schema cannot: duplicate questions, requirements, controls and option values; unknown
requirement references; unknown or free-text questions in a rule; values that do not fit a question's
answer type; `includes` on a non-multi-choice question; options on a non-choice question. Every problem
is reported with its path (for example `controls[1].requirements[0]`) in one `422 invalid_catalogue`
answer, and **nothing is stored** when there is any: an import is all or nothing.

## Lifecycle and immutability

The Super Admin console (`/admin/catalogues`) does each step below in the browser; other staff see it read-only.

| Step    | Who                          | What                                                                                                                                                                                                                                     |
| ------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Import  | platform staff (SUPER_ADMIN) | `POST /api/v1/admin/catalogue/versions` with `{ format: "json" \| "yaml", content }`. Stored as `DRAFT`. A second import of the same framework and version is `409 version_exists`.                                                      |
| Review  | any platform staff           | `GET /api/v1/admin/catalogue/versions` and `/{id}` (metadata, counts, approver), `/{id}/content` (questions, requirements, controls and rules as imported). A draft is never offered to workspaces.                                      |
| Discard | SUPER_ADMIN                  | `DELETE /api/v1/admin/catalogue/versions/{id}`: a `DRAFT` only, with its content.                                                                                                                                                        |
| Publish | SUPER_ADMIN                  | `POST /api/v1/admin/catalogue/versions/{id}/publish` with `{ confirm_grc_approval: true }`. Status `APPROVED`, with approver and time. The confirmation records that the GRC owner approved the content; the platform does not judge it. |
| Retire  | SUPER_ADMIN                  | `POST .../retire`. Existing assessments keep working; no new assessment can pin it.                                                                                                                                                      |

Once published, the version is **immutable in the database**, not only in the API: triggers refuse any
insert, update or delete of its requirements, control definitions, questions and links, any edit of
the version row, and any move other than `APPROVED → RETIRED` (which changes nothing else). `RETIRED`
is final. An assessment can only be created against an `APPROVED` version (another trigger). To correct
a catalogue, import a new version. Tests: `packages/database/test/compliance-guards.test.ts`, checks
D1–D5 of `pnpm db:verify-security`, and `packages/auth/test/compliance.test.ts`.
