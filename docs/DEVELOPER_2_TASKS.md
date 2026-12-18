# Developer 2 (Rohit): Consent & Privacy tasks

Branch `feature/consent-sdk`, PRs to `develop`. Dev freeze 24 Dec 2026, staging 26 Dec, release
sign-off 31 Dec, first clients 01 Jan 2027. Contract: `docs/openapi.yaml`, `docs/events.md`.

**Areas:** `packages/consent`, `packages/privacy`, `packages/web-sdk`, the consent / notice /
portal / rights routes and public portal in `apps/web`, webhook and outbox jobs in `apps/worker`.
Schema changes go to D1 (Yash). Domain packages never import each other: use `shared-types` or events.

## P0 (launch gate)

| ID  | Module           | Delivers                                                                                          |
| --- | ---------------- | ------------------------------------------------------------------------------------------------- |
| M07 | Applications     | Domain verification, environment, public site key, scoped server keys (hashed), rotation, revoke  |
| M08 | Purposes         | Data elements, purpose, lawful ground, owner, version, approval                                   |
| M09 | Privacy notices  | draft → approved → published → superseded; immutable published version (hash); XSS-safe rendering |
| M10 | Consent          | Grant / decline / withdraw per purpose, receipt, append-only ledger, idempotency, legacy import   |
| M11 | Cookies          | Category mapping, preference panel; only explicitly configured non-essential scripts blocked      |
| M14 | Privacy centre   | Tenant-branded portal, published notices, contact, preferences, verified self-service             |
| M15 | Rights           | Access, correction, updating, completion, erasure, nomination on D3's case engine                 |
| M16 | Grievances       | Ticket, owner, published SLA (max 90 days), reminders, escalation                                 |
| M32 | Developer centre | Web SDK, `GET /sdk/config`, `POST /processing/validate`, keys, signed webhooks, delivery log      |

## P2 (feature-flagged off)

M12 cookie scanner · M13 website scanner · M31 guardian consent (live child processing stays blocked).

## Consent contract rules

- Ledger events are hash-chained per subject (`subject_id`, pseudonymous). No raw identifiers.
- `consent_events.idempotency_key` holds `consentIdempotencyHash(...)` from `@dpdp/consent`, never the
  client string. One request with N decisions writes N events and one receipt.
- Site keys may call only `GET /sdk/config`, `POST /consent/events`, `POST /consent/withdraw`.
  `/processing/validate` is server-key only.
- Unknown or declined = deny. Withdrawal flips validation to deny and queues work via the outbox.
- Never pre-tick optional purposes. Receipts point at the exact notice version shown.

### Data Principal subject convention (privacy centre, M14)

The privacy centre verifies an email address by one-time code, then finds that person's consent by
hashing the **normalised email** (trimmed, lower-case). The portal session binds
`HMAC(LOOKUP_HMAC_KEY, "subject_ref\0email:" + email)` and looks consent up under two stored subjects:

- `ref_type` `CLIENT_REF` (what `POST /consent/events` stores): the client backend must send the
  **normalised email as `subject_ref`** for the portal to find that person's consent. Any other
  identifier (customer id, an already-hashed value) is invisible to the portal.
- `ref_type` `EMAIL` (legacy CSV imports that use `EMAIL` as `ref_type`).

The consent API has no `ref_type` field yet (question for D1), so `email:` cannot be sent literally.

## Day plan

| Date   | Work                                                                                                                        |
| ------ | --------------------------------------------------------------------------------------------------------------------------- |
| 17 Dec | Review consent tables; D2 section of `openapi.yaml` and `events.md`; hashed idempotency                                     |
| 18 Dec | M07 apps + keys; M08 purposes; M09 notice builder and publish                                                               |
| 19 Dec | `POST /consent/events`, receipts, ledger, ledger UI                                                                         |
| 20 Dec | Withdraw + outbox, `processing/validate`, legacy import                                                                     |
| 21 Dec | Web SDK, `/sdk/config`, banner + preference panel, script blocking, M11 UI, test website                                    |
| 22 Dec | Privacy portal + Data Principal identity verification                                                                       |
| 23 Dec | Rights and grievances on the shared case engine                                                                             |
| 24 Dec | Signed webhooks, developer centre page. Feature freeze                                                                      |
| 25 Dec | Playwright T04 (notice versions), T05 (consent/idempotency/withdrawal/webhook), T06 (SDK), T07 (rights); cross-tenant tests |
| 26 Dec | Fixes, staging, SDK/API regression, production SDK config, UAT, client SDK support                                          |

## Report back after each task

Files changed, tests run with results, limitations, dependencies on D1/D3, what is next.
