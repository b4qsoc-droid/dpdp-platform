# Runbook: deploy, migrate, roll back, rotate, back up, respond

For the 26 Dec 2026 staging build. Written for the person on call, who may not know the codebase.
**Hosting is not decided.** Anything that depends on the provider is marked **TBD: hosting**. Nothing
here is a promise: figures marked _assumption_ must be confirmed by the owner before anyone relies on them.

Staging holds **synthetic data only**. Never load real personal data into it.

## Release blockers

These stop the platform from holding **real personal data**, in staging or anywhere else. Each must be resolved and
signed off before real data is accepted:

1. **KMS-backed key provider.** Real personal data stays **blocked** until the master encryption key comes from a
   KMS-backed key provider instead of the environment. That work starts once hosting is decided (**TBD: hosting**).
   Until then the app runs only with `ALLOW_LOCAL_MASTER_KEY=true` (section 10), which is acceptable for synthetic data
   only. Never set it where real personal data is stored.
2. **Real agreement text.** The staging reference set's agreements are "STAGING ONLY – NOT LEGAL TEXT". Real terms,
   privacy notice and DPA come only from the legal owner, loaded as new agreement versions.
3. **Real malware scanning.** `FILE_SCANNER=clamav` with a healthy ClamAV (the worker already refuses `off` in production).

## 1. What runs where

| Component         | Image / source                       | Role                                                                                                 | Health                                                       |
| ----------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `web`             | `dpdp-web` (`apps/web/Dockerfile`)   | Next.js app and REST API, port 3000                                                                  | `GET /api/health` (live), `GET /api/ready`                   |
| `worker`          | `dpdp-worker`                        | outbox relay, email, reminders, PDF/CSV reports, malware scan                                        | `GET :8081/health`, `GET :8081/ready` (inside the container) |
| `migrate`         | `dpdp-migrate`                       | one-shot, as `dpdp_migrator`: `prisma migrate deploy`, then the reference data (`seed-reference.ts`) | exit code 0                                                  |
| `postgres`        | `postgres:18.7`                      | the database                                                                                         | `pg_isready`                                                 |
| `redis`           | `redis:8.6.10`                       | queues, rate limits                                                                                  | `PING`                                                       |
| `objectstore`     | `rustfs/rustfs:1.0.7`                | S3-compatible private buckets                                                                        | TCP 9000 (**TBD: hosting**: managed S3 later)                |
| `clamav`          | `clamav/clamav:1.5.5`                | malware scan of uploads                                                                              | image health check                                           |
| `ops` (on demand) | `dpdp-ops` (`infrastructure/backup`) | backups, restore, restore drill                                                                      | n/a                                                          |

Compose file: `infrastructure/staging/docker-compose.staging.yml`. Variables: `infrastructure/staging/.env.staging.example`.
In the commands below `STG` stands for
`docker compose -f infrastructure/staging/docker-compose.staging.yml --env-file .env.staging`.

Database roles (least privilege): `dpdp_migrator` owns the schema and runs migrations (not a superuser,
cannot create roles or databases, does not bypass row-level security); `dpdp_app` (web and worker),
`dpdp_auth` (web, identity tables) and `dpdp_platform` (web, Super Admin) are the runtime roles. The
bootstrap superuser (`POSTGRES_ADMIN_USER`) is used only by the init script and to create scratch databases
for a restore. The web and worker never receive the migrator's password.

## 2. First deploy

1. Create the env file: `infrastructure/staging/generate-env.sh .env.staging` (random secrets), or copy
   `.env.staging.example` and fill every empty value from your secret manager (**TBD: hosting**). Set
   `APP_BASE_URL`, `PUBLIC_BASE_URL`, `BETTER_AUTH_URL` (all the public origin), `S3_ENDPOINT` (must be
   reachable by the containers **and** by users' browsers: report downloads are signed links to it) and
   the `SMTP_*` values. Generate a backup key pair on a trusted machine: `age-keygen -o backup-key.txt`;
   put the **public** key in `BACKUP_AGE_RECIPIENT` and keep the private key off the staging host.
2. Build the images: `pnpm release:images` (or the three `docker build` commands in `scripts/release-check.mjs`).
   Use an exact tag or digest in `WEB_IMAGE`, `WORKER_IMAGE`, `MIGRATE_IMAGE`, never `latest` (**TBD: hosting**: registry).
3. Start: `STG up -d`. Order is enforced: datastores healthy, then `migrate` runs and must exit 0, then `web` and `worker`.
4. **Set CORS on the quarantine bucket.** Document uploads are PUT by the browser, from the app's origin, straight to a
   signed URL in `S3_BUCKET_QUARANTINE`; without a CORS rule every upload fails. With the RustFS in this compose file,
   `objectstore-init` (started by step 3) sets it from `APP_BASE_URL` and fails if it cannot; re-apply it after
   changing `APP_BASE_URL` with `STG up objectstore-init`. With a managed S3 service (**TBD: hosting**), set the same rule
   on its quarantine bucket: allowed origin = the `APP_BASE_URL` origin (scheme, host, port; no path), method `PUT`,
   headers `*`, max age 600 s. Check: `aws --endpoint-url "$S3_ENDPOINT" s3api get-bucket-cors --bucket dpdp-quarantine`
   shows exactly that origin and method.
5. Verify (section 3).
6. Reference data is loaded by `migrate` (step 3) from `templates/reference/$REFERENCE_DATA_SET` (`staging`): the plans
   with their entitlements, and agreement versions whose text is "STAGING ONLY – NOT LEGAL TEXT". It creates no users,
   tenants or demo data. `STG logs migrate` ends with a line `reference set staging: plans ... created ...`.
   (`pnpm db:seed` is different: it writes built-in placeholders for local development and refuses production.)

## 3. Deploy a new version, and verify it

1. Back up first (section 6): `STG --profile ops run --rm ops backup-postgres`.
2. Build and tag the images (`pnpm release:check` must be green first: lint, types, format, tests, drift, security checks, audit, image builds;
   then `bash infrastructure/staging/smoke-test.sh` starts them and checks `/ready`, which CI also runs).
3. Set the new tags in `.env.staging`, then migrate: `STG run --rm migrate` (see section 4).
4. Set CORS on the quarantine bucket (section 2, step 4): `STG up objectstore-init` must exit 0 and log
   `CORS on <bucket>: PUT from <APP_BASE_URL origin>`; with a managed S3 service, confirm the rule is still in place.
5. Roll the app: `STG up -d web worker`. Compose recreates only what changed.
6. Verify:
   - `curl -fsS http://<host>:<port>/api/health` returns `{"status":"ok"}` (the process is alive).
   - `curl -fsS http://<host>:<port>/api/ready` returns `status: ready` with `database`, `redis`, `object_store` all `ok`.
     A `503` names the failed dependency (`failed`) and nothing else.
   - `STG ps`: `web` and `worker` are `healthy`; `migrate` and `objectstore-init` are `Exited (0)`.
   - `STG logs --since 5m web worker`: no `level":"error"` lines you cannot explain.
   - `curl -fsSI http://<host>:<port>/sdk/v1/sdk.js` returns `200`, `content-type: text/javascript` and `cache-control: public, max-age=31536000, immutable` (section 13).

`/api/health` never checks a dependency, on purpose: a Redis or database outage must not make an
orchestrator restart healthy web processes in a loop. Route traffic by `/api/ready`; restart by `/api/health`.

## 4. Migrate

- Migrations are applied **only** by the `migrate` service (`prisma migrate deploy` as `dpdp_migrator`), before the new app starts.
- Run on its own: `STG run --rm migrate`. It prints each migration it applies and "All migrations have been successfully applied".
- Never edit a migration that has been applied anywhere. Fix forward with a new migration.
- If `migrate` fails: the app is **not** started (compose waits for success). Read the output (`STG logs migrate`).
  A failed migration runs in a transaction and is rolled back by Postgres; Prisma then records it as failed and refuses to
  continue. Do **not** hand-edit `_prisma_migrations`. Restore from the pre-deploy backup if the cause is not obvious, and
  escalate to D1 (schema owner).
- CI checks that the migrations match the Prisma schema (`pnpm db:drift`); run it locally before you tag a release.
- After the migrations, `migrate` loads the reference data set (`pnpm db:seed-reference -- --set <name>` locally). It is
  idempotent and runs in one transaction. Plans listed in the set are **upserted**: a Super Admin edit to the same fields
  of those plans is overwritten on the next deploy, so change plans in the files. Agreement versions are insert-only: if a
  version already in the database differs from its file, `migrate` fails with "already exists with different content".
  Do not edit published text; add a new version (`templates/reference/README.md`). A missing or empty file also fails
  the run: nothing is invented.

## 5. Roll back

| What went wrong                                                       | Action                                                                                                                                                                                                                                     |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| New web/worker image misbehaves, **no** schema change in this release | Put the previous tags in `.env.staging`, `STG up -d web worker`. Verify as in section 3.                                                                                                                                                   |
| New image misbehaves **and** this release migrated the schema         | Migrations are forward-only. Either ship a fix-forward release, or restore the pre-deploy backup into a fresh database and point the app at it (section 6) with the previous images. Restoring loses everything written after that backup. |
| Bad data change                                                       | Do not edit rows by hand. Audit rows are hash-chained and cannot be erased. Restore, or fix forward with a reviewed migration.                                                                                                             |

Every release that includes a migration must say, in its description, whether the previous app version still works against the new schema
(prefer additive changes: add the column, deploy, then use it, then remove the old one in a later release).

## 6. Backup and restore

Backups are **encrypted to a public key** (`age`): the staging host can create them but cannot read them. The plaintext dump is never
written to disk. Each file has a `.sha256`. **The private key is the only way to read a backup: store it where the owner decides
(TBD: hosting / key custody) and test that it opens a backup.**

```
STG --profile ops run --rm ops backup-postgres        # postgres-<db>-<UTC time>.dump.age
STG --profile ops run --rm ops backup-objectstore     # one objectstore-<bucket>-<UTC time>.tar.age per bucket
```

Files land in the `backups` volume (`/backups` in the ops container). **Copy them off the host** (**TBD: hosting**: where to). Set
`BACKUP_KEEP=14` in the ops environment to keep only the newest 14 Postgres backups.

Restore Postgres into a **new** database (it never overwrites one). Mount the private key for this command only:

```
STG --profile ops run --rm -v /secure/path/backup-key.txt:/run/age-identity:ro ops \
    restore-postgres /backups/postgres-dpdp-<time>.dump.age dpdp_restored
```

Then, to switch the app to it, stop `web` and `worker`, change the database name in the three runtime URLs (in the compose file
these use `POSTGRES_DB`; set it to `dpdp_restored`), start them, and verify (section 3). Restoring into a brand-new Postgres cluster:
start `postgres` first so the init script creates the roles, then restore.

Restore objects: `... ops restore-objectstore /backups/objectstore-<bucket>-<time>.tar.age [target-bucket]` (copies objects in;
deletes nothing).

### The restore drill (run it before a release, and after any change to backups)

`pnpm backup:restore-drill` (development stack) or
`DRILL_PROFILE=staging ENV_FILE=.env.staging bash infrastructure/backup/restore-drill.sh`:

1. backs up the live database exactly as production backups are made, with a throwaway key;
2. restores it into a scratch database and compares migrations, tables and every table's row count;
3. runs `db:verify-security` (row-level security, ledgers, privileges, triggers) **against the restored copy** with the real runtime roles;
4. drops the scratch database, always.

It proves the dump is restorable and the restored copy still enforces tenant isolation. It does **not** prove that the **real** private key
opens real backups, that off-host copies exist, or how long a restore takes at production size. Note: when the drill runs as the
non-superuser `dpdp_migrator` (staging), the two tamper-detection checks that need a superuser are skipped (43 checks run, not 45); the
development drill runs all 45.

### RPO and RTO: assumptions, to be confirmed by the owner

- **RPO** (data you can lose): equals the interval between backups. _Assumption:_ one backup a day, so up to 24 h. There is no WAL
  archiving, so no point-in-time recovery. A shorter RPO needs a schedule or WAL archiving (**TBD: hosting**).
- **RTO** (time to be back): _Assumption:_ 2 to 4 hours, manual: provision a host, restore Postgres and objects, point the app at them,
  verify. Not measured at production size: the drill was timed only on a near-empty database (a 0.5 MB dump: seconds). Re-measure with
  realistic volumes before quoting a number to anyone.
- Backups are the only copy of this data's history; the object store itself has no versioning or replication here (**TBD: hosting**).

## 7. Rotate secrets

Rotate after any suspected exposure, when someone with access leaves, and on a schedule the owner sets (**TBD**). Never paste a
secret into chat, a ticket or a commit. Edit `.env.staging` (or the secret manager), then recreate the services named.

| Secret                                         | How                                                                                                                                                                                                                         | Effect                                                                                                                                |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `DPDP_APP_DB_PASSWORD`, `_AUTH_`, `_PLATFORM_` | `ALTER ROLE dpdp_app PASSWORD '...'` as the bootstrap admin (read it from stdin, not the command line), update the env file, `STG up -d web worker`                                                                         | Short reconnect.                                                                                                                      |
| `DPDP_MIGRATOR_DB_PASSWORD`                    | `ALTER ROLE dpdp_migrator PASSWORD '...'`, update the env file. Used only by `migrate` and `ops`.                                                                                                                           | None at runtime.                                                                                                                      |
| `POSTGRES_ADMIN_PASSWORD`                      | `ALTER ROLE <admin> PASSWORD '...'`, update the env file.                                                                                                                                                                   | None at runtime.                                                                                                                      |
| `REDIS_PASSWORD`                               | Update the env file, `STG up -d redis web worker`.                                                                                                                                                                          | Queues pause briefly; jobs persist (append-only file).                                                                                |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY`    | Create the new key in the object store, update the env file, `STG up -d web worker`, then revoke the old key.                                                                                                               | Signed links issued before the change stop working.                                                                                   |
| `BETTER_AUTH_SECRET`                           | Update the env file, `STG up -d web`.                                                                                                                                                                                       | **Every session ends**: users sign in again.                                                                                          |
| `ENCRYPTION_MASTER_KEY_V<n>`                   | Add `ENCRYPTION_MASTER_KEY_V<n+1>`, set `ENCRYPTION_ACTIVE_KEY_VERSION=<n+1>`, deploy, **re-wrap** existing envelopes, only then retire the old key. Never delete a key that data still uses: that data becomes unreadable. | New writes use the new key. `rewrap()` exists in `@dpdp/crypto`, but no job re-wraps stored data yet: do not rotate until one exists. |
| `LOOKUP_HMAC_KEY`                              | **Do not rotate without a plan.** Lookup hashes (subject refs, emails, IPs) are keyed by it; a new key breaks every existing lookup until all hashes are recomputed.                                                        | Needs a migration.                                                                                                                    |
| `SMTP_PASSWORD`                                | Update the env file, `STG up -d web worker`.                                                                                                                                                                                | Mail retries then resumes.                                                                                                            |
| Backup key pair                                | `age-keygen` a new pair, put the new public key in `BACKUP_AGE_RECIPIENT`. **Keep the old private key**: it still opens old backups.                                                                                        | New backups use the new key.                                                                                                          |

## 8. Where the logs are

- Every service writes **one JSON object per line to stdout/stderr**: nothing is written to files inside the containers. Read them with
  `STG logs --since 15m web` (or `worker`). Docker keeps the last 5 files of 20 MB per container; **retention and shipping to a log
  store are TBD: hosting**.
- Fields: `t` (UTC time), `level`, `service` (`web` or `worker`), `event`, and, when there is one, `request_id`. The web logs one
  `http_request` line per API request (`method`, `route` template, `status`, `duration_ms`); the worker logs jobs by id and code.
- **Correlate by request id.** Every API response carries `x-request-id`, and every error body has `error.request_id`. Give a user's
  request id to the on-call: `STG logs web | grep <request_id>`.
- **Redaction.** Personal data, tokens, cookies, `Authorization`, API and site keys and S3 credentials are removed from log fields by key
  name and by value shape; error messages are never logged, only the error class and code. This is defence in depth, not a licence to log
  them: log ids, codes and counts. The test is `packages/logging/test/redaction.test.ts`.
- Audit trail (who did what in the product) is in the database (`audit_events`, hash-chained), not in the logs. Do not use logs as evidence of user activity.

## 9. Incident: first steps

1. **Stay calm, write down the time and what you saw.** Start an incident note (who, when, symptom). Do not delete anything.
2. **Is it up?** `curl /api/health`, `curl /api/ready`, `STG ps`. Read `failed` in the `/api/ready` body: it names the dependency.
3. **Look before you change.** `STG logs --since 30m web worker`, filter on `"level":"error"`. Note `request_id`s.
4. **Contain if data may be exposed or wrong:** stop the affected service (`STG stop web`), do not restart repeatedly, do not wipe volumes.
   **Suspected personal-data exposure or cross-tenant access is a potential personal-data breach: tell the privacy/legal owner immediately.
   The statutory duties and timings are theirs to decide, not engineering's.** Keep the logs, the audit rows and the backups untouched.
5. **Restore service** with the smallest step that works: previous image (section 5), then a backup restore (section 6) if data is damaged.
6. **Afterwards:** rotate any secret that may have been exposed (section 7), write down the cause and the fix, add a test.

Common failures:

| Symptom                                  | Likely cause and first action                                                                                         |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `/api/ready` 503, `failed: ["database"]` | Postgres down, role password wrong or changed, or connection limit. `STG ps postgres`, `STG logs postgres`.           |
| `failed: ["redis"]`                      | Redis down or password mismatch. `STG logs redis`. Queues resume when it returns; nothing is lost (append-only file). |
| `failed: ["object_store"]`               | Store down, keys wrong, or a bucket missing. `STG logs objectstore objectstore-init`.                                 |
| `failed: ["configuration"]`              | The web could not start with its environment. Names of the bad variables are in `STG logs web` (never values).        |
| Reports stay `QUEUED`                    | Worker down or its `reports` queue not started (object store not configured). `STG logs worker`.                      |
| Uploads stay `PENDING`                   | ClamAV not healthy or `FILE_SCANNER=off`. By design nothing is released until a scan says CLEAN.                      |
| Emails not arriving                      | `SMTP_*` wrong or provider down. The worker retries with backoff; `STG logs worker` shows `job_failed` with a code.   |
| `migrate` fails                          | Section 4.                                                                                                            |

## 10. Known gaps (read before staging is used by anyone)

- **Master encryption key from the environment.** The app refuses this in production unless `ALLOW_LOCAL_MASTER_KEY=true`, which staging sets.
  Acceptable for synthetic data only. Real personal data is blocked until the KMS-backed key provider exists (release blocker 1).
- **Placeholder plans and staging-only agreement text.** The `staging` reference set's plans and limits are PLACEHOLDER
  (product owner); its agreements are not legal text (release blocker 2).
- **ClamAV needs about 3 GB of RAM** and a few minutes to load signatures on first start. The worker will not start until it is healthy.
- **PDF reports need the Chromium in the worker image** (installed by default; Latin script fonts only, so Indic-script text in a report would not render).
- **Single host, no high availability, no TLS in these files.** Put a TLS-terminating proxy in front of the web port (**TBD: hosting**).
- **No WAL archiving, no object versioning:** see RPO above.
- **No metrics or alerting.** Health endpoints and logs only (**TBD: hosting**).
- **Image sizes** are reported by `docker images`; the worker image is large because of Chromium (build with `--build-arg WITH_CHROMIUM=false` for a smaller image without PDF reports).

## 11. Provider-specific items (all TBD: hosting)

Container registry and image promotion; secret manager; TLS and domain; managed S3 replacing RustFS (and its endpoint, region, keys);
managed Postgres or self-hosted volumes and snapshots; off-host backup storage and its retention; KMS for the master key; email
provider; log shipping and retention; metrics and alerting; scheduling of backups and of the restore drill.

## 12. D2: consent, privacy centre, rights, webhooks (staging needs)

Written by D2 (22 Dec 2026), **needs D1 review** (this is D1's file; D2 owns only this section). Facts below come from the code on
`develop` at `d78f598`; anything not decided is marked **undecided** and nothing is invented.

| Need                                | What to do on staging                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_BASE_URL`                   | Required by the `web` service in `docker-compose.staging.yml` (the worker reads it as optional). Set it to the public **https origin of the web app** with no path, e.g. the staging host. It builds `notice_url` in `GET /sdk/config` (`{PUBLIC_BASE_URL}/p/{slug}/notices/{id}`, `null` while no centre is published) and the privacy-centre links in emails. Wrong or empty: the SDK shows no notice link and emails carry no link. The host itself is **undecided** (section 11, TLS and domain).                                                                                                                                                                                                                                                                           |
| Where the SDK bundle is served from | The web app serves it at `/sdk/v1/sdk.js` (section 13), built from `packages/web-sdk` during the web build. The snippet uses `PUBLIC_BASE_URL` and carries the SRI hash. **Undecided:** the CDN hostname (hosting decision).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Privacy-centre slug flow            | A client admin sets the slug (3 to 40 characters `a-z0-9-`, reserved words refused) under **Privacy centre**, saves, then publishes. Publishing needs the privacy contact (name and email) and at least one **published** notice (`privacy_contact_required`, `no_published_notice`); the slug is locked while published. The public pages are `/p/{slug}`, `/p/{slug}/notices/{id}` and `/p/{slug}/me`. An unknown, unpublished or closed workspace gives one identical 404. The privacy contact, grievance officer and rights response period are set under **Privacy centre > Privacy contact and response period** (`/privacy/centre/contact`; CLIENT_ADMIN and PRIVACY_OFFICER).                                                                                           |
| Subject-signing secret for a client | Per application, in **Applications**: create a subject-signing secret (shown **once**; the server keeps it encrypted), give it to the client's **backend** only, never to a browser. The client's backend signs a short-lived, single-use subject token (format and example: `docs/openapi.yaml`, `/applications/{id}/subject-signing-secrets`, and the Developer centre). Rotate: `POST /subject-signing-secrets/{id}/rotate`; revoke: `/revoke`. Without a secret, withdrawal by an **identified** person from a website is refused (anonymous visitors do not need one).                                                                                                                                                                                                     |
| Webhook egress (SSRF guard)         | The guard (`packages/webhooks/src/ssrf.ts`) has **no switch**: HTTPS only, and every address a name resolves to must be public (loopback, private, link-local including the metadata address, CGNAT, documentation, multicast and similar ranges are refused), at creation **and again before each delivery**. Staging must not add an exception. The worker needs outbound HTTPS and **working DNS**; allow egress to public addresses only (**TBD: hosting**, firewall). A receiver on a private network cannot be used on staging: use a public HTTPS test receiver.                                                                                                                                                                                                         |
| Redis keys                          | Single-use subject token: `consent:subject-jti:{tenantId}:{jti}` (SET NX, expiry = token expiry + skew; **if Redis is down the withdrawal is refused, not allowed**). Consent nonce: `dpdp:consent:nonce:{tenantId}:{applicationId}:{nonce}`. Rate limits (prefix `dpdp:rl:`): `consent:{config\|events\|withdraw}:{credential}:{ip hash}`, and `privacy:{scope}:ip:{ip hash}`, `privacy:{scope}:slug:{slug}`, `privacy:start:email:{tenantId}:{email hash}`, `privacy:complete:email:…`, `privacy:request:{tenantId}:{subject}`, `privacy:grievance:{tenantId}:{subject}`. Keys hold hashes and ids only, never an address or a name. **Do not `FLUSHALL` Redis on staging during UAT**: it forgets used tokens (replay becomes possible until they expire) and resets limits. |
| KMS adapter (**release blocker**)   | Rights requests, grievances and the portal's email verification encrypt personal data. A production build refuses `LocalKeyProvider` (`KeyConfigError`), so these routes fail unless `ALLOW_LOCAL_MASTER_KEY=true`, which staging sets for **synthetic data only**. `KmsKeyProvider` exists but **no concrete KMS client** is written (a hosting-dependent task, owner D1; release blocker 1 above). Until it exists: real personal data in requests or grievances is **not allowed**, and T07.8 stays MANUAL and unproved (`docs/release/D2-acceptance.md`).                                                                                                                                                                                                                   |

### D2 synthetic staging data

A tester signs up and creates a workspace first (UAT guide, steps 3 to 7). Then an operator runs, with the web container's environment
(it needs `DATABASE_MIGRATION_URL` and the master key variables):

```sh
pnpm db:seed-d2-staging -- --tenant <workspace slug> --confirm-synthetic
```

It is **not** part of `db:seed-reference` or of the `migrate` service (those create no workspaces). It adds, to that workspace only and only
if missing: one application on `staging-site.example.test` (domain **PENDING**: a reserved name cannot be verified), one purpose and one
notice, both **DRAFT** and the notice titled "STAGING ONLY – synthetic notice, not legal text", one **published** privacy centre
(`stg-d2-<12 hex>`; it lists no notice until UAT publishes one), and one **DISABLED** webhook endpoint at
`https://receiver.example.test/…` (unreachable by design; its secret is discarded, rotate it in the UI to get one). No users, names, emails,
approvals or legal text are created. Re-running creates nothing new.

### Once after deploy: seal old plain-text contact rows

Privacy-centre contact columns saved before the settings screen existed may still hold plain text. Run this **once** after the deploy that
contains the settings module (web container environment: `DATABASE_MIGRATION_URL` and the master key variables):

```sh
pnpm --filter @dpdp/privacy run reseal-contacts -- --confirm
```

It seals only unsealed, non-empty contact columns in `tenant_profiles`, is safe to repeat (a second run prints `sealed 0 column(s) in 0 profile(s)`)
and prints counts only, never a value.

E2E and UAT port note: `TEST_SITE_PORT` (default 4010) moves the SDK test site and its API (port + 1) when another project holds 4010.

## 13. Serving the browser SDK (`/sdk/v1/sdk.js`)

Added by D2 (`fix/d2-settings-sdk`), **needs D1 review**. The app serves the SDK bundle itself.

- **What:** `GET /sdk/v1/sdk.js` on the web app. No session, no cookie. Headers: `Content-Type: text/javascript; charset=utf-8`,
  `Cache-Control: public, max-age=31536000, immutable`, `Access-Control-Allow-Origin: *` (no credentials), `Cross-Origin-Resource-Policy: cross-origin`,
  `X-Content-Type-Options: nosniff`. The app's CSP and `same-origin` resource policy are deliberately **not** sent on this path (`apps/web/src/proxy.ts`).
- **Where the bytes come from:** `pnpm --filter @dpdp/web build` (and the Dockerfile's `RUN pnpm --filter @dpdp/web build`) first runs
  `pnpm --filter @dpdp/web-sdk run build`, and `next.config.ts` inlines `packages/web-sdk/dist/sdk.js` into the server bundle. There is no
  copied file to forget; a web image always carries the SDK of its own commit.
- **Immutable means immutable.** Browsers and any CDN keep the file for a year, and customers pin it with `integrity`. Once `/sdk/v1/sdk.js` has been
  served on staging or production, **a rebuild must produce the same bytes or the change must ship under a new path** (guarded by `packages/web-sdk/test/v1-immutable.test.ts`, which compares the built bytes with `test/v1.sha384`) (`/sdk/v2/`, and add a route).
  Rebuilding with a different Node, Vite or dependency version can change the bytes: build releases from the pinned image only (Dockerfile).
- **Integrity hash:** the Applications and Developer centre screens print the snippet with `integrity="sha384-..."` computed from the bytes the running
  server serves. To check by hand: `curl -fsS https://<host>/sdk/v1/sdk.js | openssl dgst -sha384 -binary | openssl base64 -A` (prefix `sha384-`).
  The tag needs `crossorigin="anonymous"` or the browser refuses to check the hash on another site.
- **Address in the snippet:** `PUBLIC_BASE_URL` (fallback `APP_BASE_URL`). **Undecided:** the CDN hostname (hosting decision, 23 Dec). When it is chosen,
  put the CDN in front of `/sdk/v1/sdk.js` (the origin already sends the right headers) and change the host in `apps/web/src/lib/sdk-delivery.ts` (`sdkUrl`);
  customers must copy the snippet again. The integrity hash does not change.
- **Customer CSP:** the site needs the SDK host in `script-src` (or the matching hash) and the API host in `connect-src` (`packages/web-sdk/README.md`).
- **E2E:** `pnpm e2e:sdk` builds the web app, starts it on port 4012 and the synthetic test site on 4010; the site loads `http://localhost:4012/sdk/v1/sdk.js`
  cross-origin with its hash under a strict CSP, and a wrong hash is refused.
