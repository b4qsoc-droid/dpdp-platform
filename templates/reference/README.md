# Reference data sets

Loaded by `pnpm db:seed-reference -- --set <name>` (`packages/database/scripts/seed-reference.ts`), and by the
staging `migrate` service after `prisma migrate deploy`. A set is a directory here with:

- `plans.json`: plans and their entitlements. **Upserted**: a plan listed here is created or brought back to
  these values on every run (Super Admin edits to the same fields of these plans are overwritten). Plans and
  entitlements that are not listed are never touched or deleted.
- `agreements.json` plus the text files it names: agreement versions. **Insert only**: a version that
  already exists with the same text is left alone; one that exists with **different** text stops the run with an
  error, because published agreement versions are immutable. Change text by adding a new version.

Nothing is invented: a missing or empty file stops the run. Exactly one active trial plan is required.

A plan `code` and an agreement `version` are written to the audit log on sign-up, so they must pass its
metadata rules: no 7 or more digits in a row (`PLAN1234567` and `20261222` are refused; use `v2026-12-22`).
The loader refuses such a value and names the field.

| Set       | Status                                                                                                              |
| --------- | ------------------------------------------------------------------------------------------------------------------- |
| `staging` | Synthetic. Plans and limits are PLACEHOLDER (product owner). Agreement texts are **STAGING ONLY – NOT LEGAL TEXT**. |

Real agreement text comes only from the legal owner. Do not edit the staging texts into something that reads like legal terms.
