/**
 * Database security verification (T02 isolation, T05 consent ledger, T10/M34 audit ledger).
 *
 * Connects with the REAL runtime roles (dpdp_app, dpdp_auth, dpdp_platform) and the owner role,
 * runs structural and behavioural checks, then removes everything it created:
 *   - tenant-scoped test data is written inside one transaction that is ROLLED BACK;
 *   - the two synthetic test users are deleted at the end.
 * Uses synthetic data only. Never point this at production.
 *
 * Run: pnpm db:verify-security   (exit code 1 if any check fails)
 */
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import pg from 'pg';

const here = path.dirname(fileURLToPath(import.meta.url));
loadEnv({ path: path.resolve(here, '../../../.env'), quiet: true });

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name} in .env (run: pnpm setup:env)`);
  return value;
}

if (process.env.NODE_ENV === 'production') {
  throw new Error('verify-security must not run against production.');
}

/** Tables without tenant_id. Adding a table here requires D1 review. */
const GLOBAL_TABLES = new Set([
  '_prisma_migrations',
  'tenants',
  'users',
  'sessions',
  'accounts',
  'verifications',
  'two_factors',
  'platform_staff',
  'platform_audit_events',
  'plans',
  'plan_entitlements',
  'agreement_documents',
  'terms_acceptances',
  'regulatory_frameworks',
  'catalogue_versions',
  'requirements',
  'control_definitions',
  'control_definition_requirements',
  'applicability_questions',
  'templates',
  'template_versions',
]);

const APPEND_ONLY = [
  'audit_events',
  'consent_events',
  'consent_receipts',
  'processing_decisions',
  'privacy_request_events',
  'grievance_events',
  'control_status_events',
  'ledger_checkpoints',
];

type Result = { name: string; ok: boolean; detail?: string };
const results: Result[] = [];
function check(name: string, ok: boolean, detail?: string): void {
  results.push({ name, ok, ...(detail ? { detail } : {}) });
}

/** Runs fn inside a savepoint and returns the Postgres error code it raised (or null). */
async function expectError(
  client: pg.PoolClient | pg.Client,
  fn: () => Promise<unknown>,
): Promise<string | null> {
  const sp = `sp_${randomBytes(4).toString('hex')}`;
  await client.query(`SAVEPOINT ${sp}`);
  try {
    await fn();
    await client.query(`RELEASE SAVEPOINT ${sp}`);
    return null;
  } catch (err) {
    await client.query(`ROLLBACK TO SAVEPOINT ${sp}`);
    return (err as { code?: string }).code ?? 'UNKNOWN';
  }
}

async function setContext(client: pg.Client, tenantId: string, userId: string): Promise<void> {
  await client.query(
    `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`,
    [tenantId, userId],
  );
}

async function structuralChecks(owner: pg.Client): Promise<void> {
  const tables = await owner.query<{ table_name: string; has_tenant: boolean; rls: boolean }>(`
    SELECT c.relname AS table_name,
           EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped) AS has_tenant,
           c.relrowsecurity AS rls
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r'
     ORDER BY 1`);

  const policies = await owner.query<{ tablename: string }>(
    `SELECT tablename FROM pg_policies WHERE schemaname = 'public' AND policyname = 'tenant_isolation'`,
  );
  const withPolicy = new Set(policies.rows.map((r) => r.tablename));

  const fks = await owner.query<{ table_name: string }>(`
    SELECT DISTINCT cl.relname AS table_name
      FROM pg_constraint co
      JOIN pg_class cl ON cl.oid = co.conrelid
      JOIN pg_class ref ON ref.oid = co.confrelid
      JOIN pg_attribute a ON a.attrelid = co.conrelid AND a.attnum = co.conkey[1]
     WHERE co.contype = 'f' AND ref.relname = 'tenants' AND a.attname = 'tenant_id'
       AND cardinality(co.conkey) = 1`);
  const withTenantFk = new Set(fks.rows.map((r) => r.table_name));

  const tenantTables = tables.rows.filter((t) => t.has_tenant);
  const missingRls = tenantTables
    .filter((t) => !t.rls || !withPolicy.has(t.table_name))
    .map((t) => t.table_name);
  const missingFk = tenantTables
    .filter((t) => !withTenantFk.has(t.table_name))
    .map((t) => t.table_name);
  const unclassified = tables.rows
    .filter((t) => !t.has_tenant && !GLOBAL_TABLES.has(t.table_name))
    .map((t) => t.table_name);

  check(
    `S1 all ${tenantTables.length} tenant tables have RLS + tenant_isolation policy`,
    missingRls.length === 0,
    missingRls.join(', '),
  );
  check(
    'S2 all tenant tables have FK tenant_id -> tenants(id)',
    missingFk.length === 0,
    missingFk.join(', '),
  );
  check(
    'S3 every table is tenant-scoped or an approved global table',
    unclassified.length === 0,
    unclassified.join(', '),
  );

  const roles = await owner.query<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>(
    `SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname IN ('dpdp_app','dpdp_auth','dpdp_platform')`,
  );
  check(
    'S4 runtime roles exist, are not superuser and cannot bypass RLS',
    roles.rowCount === 3 && roles.rows.every((r) => !r.rolsuper && !r.rolbypassrls),
  );

  const priv = async (role: string, table: string, p: string): Promise<boolean> =>
    (
      await owner.query<{ ok: boolean }>(`SELECT has_table_privilege($1, $2, $3) AS ok`, [
        role,
        `public.${table}`,
        p,
      ])
    ).rows[0]!.ok;

  const mutableLedgers: string[] = [];
  for (const t of APPEND_ONLY) {
    if ((await priv('dpdp_app', t, 'UPDATE')) || (await priv('dpdp_app', t, 'DELETE')))
      mutableLedgers.push(t);
  }
  check(
    'S5 dpdp_app cannot UPDATE/DELETE append-only ledgers',
    mutableLedgers.length === 0,
    mutableLedgers.join(', '),
  );

  const authLeaks: string[] = [];
  for (const t of ['accounts', 'sessions', 'two_factors', 'verifications']) {
    if (await priv('dpdp_app', t, 'SELECT')) authLeaks.push(`dpdp_app:${t}`);
    if (await priv('dpdp_platform', t, 'SELECT')) authLeaks.push(`dpdp_platform:${t}`);
  }
  check(
    'S6 credential tables readable only by dpdp_auth',
    authLeaks.length === 0,
    authLeaks.join(', '),
  );

  const platformLeaks: string[] = [];
  for (const t of [
    'consent_events',
    'privacy_requests',
    'evidence',
    'audit_events',
    'subjects',
    'incidents',
  ]) {
    if (await priv('dpdp_platform', t, 'SELECT')) platformLeaks.push(t);
  }
  check(
    'S7 platform operator has no access to tenant business data',
    platformLeaks.length === 0,
    platformLeaks.join(', '),
  );

  const authOnTenantData = await priv('dpdp_auth', 'consent_events', 'SELECT');
  check('S8 auth role has no access to tenant business data', !authOnTenantData);

  // M01/M03: billing and support-access writes are limited to the roles that own them.
  const wrongPrivileges: string[] = [];
  const expectPriv = async (role: string, table: string, p: string, expected: boolean) => {
    if ((await priv(role, table, p)) !== expected) {
      wrongPrivileges.push(`${role}:${table}:${p}`);
    }
  };
  await expectPriv('dpdp_app', 'entitlement_overrides', 'INSERT', false);
  await expectPriv('dpdp_app', 'entitlement_overrides', 'UPDATE', false);
  await expectPriv('dpdp_app', 'entitlement_overrides', 'DELETE', false);
  await expectPriv('dpdp_app', 'subscriptions', 'UPDATE', false);
  await expectPriv('dpdp_app', 'subscriptions', 'DELETE', false);
  await expectPriv('dpdp_app', 'support_access_grants', 'INSERT', false);
  await expectPriv('dpdp_app', 'support_access_grants', 'DELETE', false);
  await expectPriv('dpdp_platform', 'support_access_grants', 'UPDATE', false);
  await expectPriv('dpdp_platform', 'support_access_grants', 'DELETE', false);
  await expectPriv('dpdp_platform', 'platform_audit_events', 'UPDATE', false);
  await expectPriv('dpdp_platform', 'platform_audit_events', 'DELETE', false);
  check(
    'S10 tenants cannot grant themselves plans or write support grants; staff cannot decide them',
    wrongPrivileges.length === 0,
    wrongPrivileges.join(', '),
  );

  const grantPolicies = await owner.query<{ policyname: string; cmd: string }>(
    `SELECT policyname, cmd FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'support_access_grants' AND 'dpdp_platform' = ANY(roles)`,
  );
  check(
    'S11 platform role may only read and request support grants (no broad policy)',
    grantPolicies.rows.length === 2 &&
      grantPolicies.rows.some((r) => r.policyname === 'platform_read' && r.cmd === 'SELECT') &&
      grantPolicies.rows.some((r) => r.policyname === 'platform_request' && r.cmd === 'INSERT'),
    grantPolicies.rows.map((r) => `${r.policyname}/${r.cmd}`).join(', '),
  );

  // M33: the relay reaches outbox_events only through its SECURITY DEFINER functions.
  const outboxWrong: string[] = [];
  for (const p of ['UPDATE', 'DELETE']) {
    if (await priv('dpdp_app', 'outbox_events', p)) outboxWrong.push(`dpdp_app:${p}`);
  }
  for (const p of ['SELECT', 'INSERT']) {
    if (!(await priv('dpdp_app', 'outbox_events', p))) outboxWrong.push(`dpdp_app:${p} missing`);
  }
  check(
    'S12 the application role can append and read outbox events but never update or delete them',
    outboxWrong.length === 0,
    outboxWrong.join(', '),
  );

  // SDK CORS preflight: one boolean function, executable by the application role only.
  const hostnameFn = await owner.query<{
    app: boolean;
    auth: boolean;
    platform: boolean;
    definer: boolean;
    ret: string;
  }>(
    `SELECT has_function_privilege('dpdp_app', 'app_hostname_is_verified(text)', 'EXECUTE') AS app,
            has_function_privilege('dpdp_auth', 'app_hostname_is_verified(text)', 'EXECUTE') AS auth,
            has_function_privilege('dpdp_platform', 'app_hostname_is_verified(text)', 'EXECUTE') AS platform,
            p.prosecdef AS definer,
            pg_get_function_result(p.oid) AS ret
       FROM pg_proc p WHERE p.proname = 'app_hostname_is_verified'`,
  );
  const hf = hostnameFn.rows[0];
  check(
    'S13 the SDK hostname check returns a boolean, is SECURITY DEFINER and is executable by dpdp_app only',
    hf !== undefined && hf.app && !hf.auth && !hf.platform && hf.definer && hf.ret === 'boolean',
    JSON.stringify(hf),
  );

  // M34 / malware scan: the worker's upload discovery returns ids only and is for dpdp_app only; a
  // generated report is evidence, so the trigger is installed on the table.
  const scanFn = await owner.query<{
    app: boolean;
    auth: boolean;
    platform: boolean;
    pub: boolean;
    definer: boolean;
    pinned: boolean;
    cols: string;
  }>(
    `SELECT has_function_privilege('dpdp_app', p.oid, 'EXECUTE') AS app,
            has_function_privilege('dpdp_auth', p.oid, 'EXECUTE') AS auth,
            has_function_privilege('dpdp_platform', p.oid, 'EXECUTE') AS platform,
            has_function_privilege('public', p.oid, 'EXECUTE') AS pub,
            p.prosecdef AS definer,
            coalesce(p.proconfig::text LIKE '%search_path=%', false) AS pinned,
            pg_get_function_result(p.oid) AS cols
       FROM pg_proc p WHERE p.proname = 'app_pending_file_scans'`,
  );
  const sf = scanFn.rows[0];
  check(
    'S14 the upload-scan discovery function returns ids only, is SECURITY DEFINER with a pinned search_path and is executable by dpdp_app only',
    sf !== undefined &&
      sf.app &&
      !sf.auth &&
      !sf.platform &&
      !sf.pub &&
      sf.definer &&
      sf.pinned &&
      sf.cols === 'TABLE(tenant_id uuid, file_object_id uuid)',
    JSON.stringify(sf),
  );
  const reportGuard = await owner.query<{ n: string }>(
    `SELECT count(*) AS n FROM pg_trigger
      WHERE tgrelid = 'report_snapshots'::regclass AND tgname = 'trg_report_snapshots_guard' AND NOT tgisinternal`,
  );
  check(
    'S15 a generated report snapshot is protected from change and deletion by a trigger',
    Number(reportGuard.rows[0]?.n) === 1,
  );

  // D3 governance jobs: cross-tenant discovery for the nightly jobs and the reminder scan. Each is a
  // SECURITY DEFINER function with a fixed search_path, executable by dpdp_app only (never PUBLIC, never the
  // auth or platform roles), and it may return ids, text kinds and timestamps only: nothing from a tenant's
  // own data such as a title or a name.
  const definerChecks: { id: string; fn: string }[] = [
    { id: 'S16', fn: 'app_active_tenant_ids' },
    { id: 'S17', fn: 'app_governance_reminder_candidates' },
  ];
  for (const { id, fn } of definerChecks) {
    const q = await owner.query<{
      n: string;
      app: boolean;
      auth: boolean;
      platform: boolean;
      pub: boolean;
      definer: boolean;
      search_path: string | null;
      result_types: string[];
    }>(
      `SELECT count(*) OVER () AS n,
              has_function_privilege('dpdp_app', p.oid, 'EXECUTE') AS app,
              has_function_privilege('dpdp_auth', p.oid, 'EXECUTE') AS auth,
              has_function_privilege('dpdp_platform', p.oid, 'EXECUTE') AS platform,
              has_function_privilege('public', p.oid, 'EXECUTE') AS pub,
              p.prosecdef AS definer,
              (SELECT substr(c, length('search_path=') + 1) FROM unnest(p.proconfig) c
                WHERE c LIKE 'search_path=%') AS search_path,
              coalesce((SELECT array_agg(format_type(t.type_oid, NULL))
                 FROM unnest(p.proallargtypes, p.proargmodes) AS t(type_oid, mode)
                WHERE t.mode = 't'), ARRAY[]::text[]) AS result_types
         FROM pg_proc p
        WHERE p.proname = $1 AND p.pronamespace = 'public'::regnamespace`,
      [fn],
    );
    const r = q.rows[0];
    const typesOk =
      r !== undefined &&
      r.result_types.length > 0 &&
      r.result_types.every((t) => ['uuid', 'text', 'timestamp without time zone'].includes(t));
    check(
      `${id} ${fn}() is SECURITY DEFINER with a fixed search_path, executable by dpdp_app only (never PUBLIC) and returns only uuid, text and timestamp columns`,
      r !== undefined &&
        Number(r.n) === 1 &&
        r.definer &&
        r.search_path === 'public, pg_temp' &&
        r.app &&
        !r.auth &&
        !r.platform &&
        !r.pub &&
        typesOk,
      JSON.stringify(r),
    );
  }

  // Migration 0005: "own rows" policies must not widen a tenant context.
  const userScope = await owner.query<{ policyname: string; qual: string }>(
    `SELECT policyname, qual FROM pg_policies
      WHERE schemaname = 'public'
        AND ((tablename = 'memberships' AND policyname = 'own_memberships')
          OR (tablename = 'tenants' AND policyname = 'tenant_self_select'))`,
  );
  const widening = userScope.rows
    .filter((r) => !/app_current_tenant\(\) IS NULL/.test(r.qual))
    .map((r) => r.policyname);
  check(
    'S9 user-scope policies apply only without a tenant context',
    userScope.rows.length === 2 && widening.length === 0,
    widening.join(', ') || `found ${userScope.rows.length}/2 policies`,
  );
}

async function behaviouralChecks(
  app: pg.Client,
  auth: pg.Client,
  platform: pg.Client,
): Promise<void> {
  const userA = randomUUID();
  const userB = randomUUID();
  const now = new Date();

  // Synthetic users (committed; deleted in finally).
  for (const id of [userA, userB]) {
    await auth.query(
      `INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES ($1, $2, $3, true, $4, $4)`,
      [id, 'Verify Test', `verify-${id}@example.invalid`, now],
    );
  }

  try {
    await app.query('BEGIN');

    // B0: no context -> nothing visible, nothing insertable.
    const noCtx = await app.query(`SELECT count(*)::int AS n FROM applications`);
    const noCtxInsert = await expectError(app, () =>
      app.query(
        `INSERT INTO departments (id, tenant_id, name, created_at, updated_at) VALUES (gen_random_uuid(), gen_random_uuid(), 'x', now(), now())`,
      ),
    );
    check(
      'B0 without tenant context: zero rows visible and inserts rejected',
      noCtx.rows[0].n === 0 && noCtxInsert !== null,
      `insert error=${noCtxInsert}`,
    );

    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const appA = randomUUID();
    const appB = randomUUID();
    const siteKeyA = `pk_test_${randomBytes(12).toString('hex')}`;

    for (const [tenant, user, appId, siteKey] of [
      [tenantA, userA, appA, siteKeyA],
      [tenantB, userB, appB, `pk_test_${randomBytes(12).toString('hex')}`],
    ] as const) {
      await setContext(app, tenant, user);
      await app.query(
        `INSERT INTO tenants (id, slug, name, status, provisioning_key, created_by_id, created_at, updated_at)
         VALUES ($1, $2, 'Verify Tenant', 'PROVISIONED', $3, $4, now(), now())`,
        [tenant, `verify-${tenant}`, `prov-${tenant}`, user],
      );
      await app.query(
        `INSERT INTO memberships (id, tenant_id, user_id, role, status, created_at, updated_at)
         VALUES (gen_random_uuid(), $1, $2, 'CLIENT_ADMIN', 'ACTIVE', now(), now())`,
        [tenant, user],
      );
      await app.query(
        `INSERT INTO applications (id, tenant_id, name, environment, status, site_key, created_by_id, created_at, updated_at)
         VALUES ($1, $2, 'Verify App', 'DEVELOPMENT', 'ACTIVE', $3, $4, now(), now())`,
        [appId, tenant, siteKey, user],
      );
    }

    // Context = tenant B from here.
    await setContext(app, tenantB, userB);

    const visible = await app.query<{ id: string }>(`SELECT id FROM applications`);
    check(
      'B1 tenant B sees only its own applications',
      visible.rowCount === 1 && visible.rows[0]!.id === appB,
    );

    const guessed = await app.query(`SELECT id FROM applications WHERE id = $1`, [appA]);
    const updated = await app.query(`UPDATE applications SET name = 'hijack' WHERE id = $1`, [
      appA,
    ]);
    const deleted = await app.query(`DELETE FROM applications WHERE id = $1`, [appA]);
    check(
      'B2 guessed IDs from tenant A: not readable, updatable or deletable',
      guessed.rowCount === 0 && updated.rowCount === 0 && deleted.rowCount === 0,
    );

    const crossLink = await expectError(app, () =>
      app.query(
        `INSERT INTO application_domains (id, tenant_id, application_id, hostname, method, verification_token_hash, status, created_at)
         VALUES (gen_random_uuid(), $1, $2, 'evil.example.in', 'DNS_TXT', 'x', 'PENDING', now())`,
        [tenantB, appA],
      ),
    );
    check(
      "B3 composite FK blocks linking to another tenant's row",
      crossLink === '23503',
      `code=${crossLink}`,
    );

    const foreignWrite = await expectError(app, () =>
      app.query(
        `INSERT INTO departments (id, tenant_id, name, created_at, updated_at) VALUES (gen_random_uuid(), $1, 'x', now(), now())`,
        [tenantA],
      ),
    );
    check(
      'B4 RLS WITH CHECK blocks writing rows for another tenant',
      foreignWrite === '42501',
      `code=${foreignWrite}`,
    );

    const tenantsVisible = await app.query<{ id: string }>(`SELECT id FROM tenants`);
    check(
      'B5 tenants table shows only the current/member tenant',
      tenantsVisible.rows.every((r) => r.id === tenantB),
    );

    const usersVisible = await app.query<{ id: string }>(
      `SELECT id FROM users WHERE id IN ($1, $2)`,
      [userA, userB],
    );
    check(
      'B6 users of other tenants are not visible',
      usersVisible.rowCount === 1 && usersVisible.rows[0]!.id === userB,
    );

    const selfUnsuspend = await expectError(app, () =>
      app.query(`UPDATE tenants SET status = 'SUSPENDED' WHERE id = $1`, [tenantB]),
    );
    check(
      'B7 tenant cannot change its own suspension status',
      selfUnsuspend === '42501',
      `code=${selfUnsuspend}`,
    );

    // Consent ledger.
    const purpose = randomUUID();
    const purposeVersion = randomUUID();
    const subject = randomUUID();
    await app.query(
      `INSERT INTO purposes (id, tenant_id, key, status, created_at, updated_at) VALUES ($1, $2, 'marketing_email', 'ACTIVE', now(), now())`,
      [purpose, tenantB],
    );
    await app.query(
      `INSERT INTO purpose_versions (id, tenant_id, purpose_id, version, name, description, lawful_ground, status,
                                     created_by_id, approved_by_id, approved_at, created_at, updated_at)
       VALUES ($1, $2, $3, 1, 'Marketing email', 'Send product updates', 'CONSENT', 'APPROVED', $4, $4, now(), now(), now())`,
      [purposeVersion, tenantB, purpose, userB],
    );
    await app.query(
      `INSERT INTO subjects (id, tenant_id, ref_type, ref_hash, first_seen_at, created_at) VALUES ($1, $2, 'customer_id', $3, now(), now())`,
      [subject, tenantB, randomBytes(32).toString('hex')],
    );
    const insertConsent = (decision: string, key: string) =>
      app.query(
        `INSERT INTO consent_events (id, tenant_id, subject_id, purpose_id, purpose_version_id, decision, source,
                                     actor_type, occurred_at, idempotency_key)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, 'SERVER_API', 'API_KEY', now(), $6)`,
        [tenantB, subject, purpose, purposeVersion, decision, key],
      );
    await insertConsent('GRANTED', 'idem-1');
    const stateAfterGrant = await app.query<{ decision: string }>(
      `SELECT decision FROM consent_states WHERE subject_id = $1 AND purpose_id = $2`,
      [subject, purpose],
    );
    await insertConsent('WITHDRAWN', 'idem-2');
    const stateAfterWithdraw = await app.query<{ decision: string }>(
      `SELECT decision FROM consent_states WHERE subject_id = $1 AND purpose_id = $2`,
      [subject, purpose],
    );
    check(
      'B8 consent state derived transactionally (GRANTED -> WITHDRAWN immediately)',
      stateAfterGrant.rows[0]?.decision === 'GRANTED' &&
        stateAfterWithdraw.rows[0]?.decision === 'WITHDRAWN',
    );

    const dup = await expectError(app, () => insertConsent('GRANTED', 'idem-1'));
    check(
      'B9 retry with the same idempotency key cannot create a duplicate event',
      dup === '23505',
      `code=${dup}`,
    );

    const tamper = await expectError(app, () =>
      app.query(`UPDATE consent_events SET decision = 'GRANTED' WHERE subject_id = $1`, [subject]),
    );
    const erase = await expectError(app, () =>
      app.query(`DELETE FROM consent_events WHERE subject_id = $1`, [subject]),
    );
    check(
      'B10 consent ledger rejects UPDATE and DELETE',
      tamper === '42501' && erase === '42501',
      `update=${tamper} delete=${erase}`,
    );

    const consentChain = await app.query<{ ok: boolean; checked: string }>(
      `SELECT * FROM app_verify_consent_chain($1, $2)`,
      [tenantB, subject],
    );
    const seqs = await app.query<{ seq: string }>(
      `SELECT seq FROM consent_events WHERE subject_id = $1 ORDER BY seq`,
      [subject],
    );
    check(
      'B11 consent hash chain verifies (seq 1..2)',
      consentChain.rows[0]?.ok === true &&
        Number(consentChain.rows[0].checked) === 2 &&
        seqs.rows.map((r) => Number(r.seq)).join(',') === '1,2',
    );

    // Audit ledger.
    for (const action of ['tenant.provisioned', 'application.created', 'consent.withdrawn']) {
      await app.query(
        `INSERT INTO audit_events (id, tenant_id, actor_type, actor_id, action, metadata) VALUES (gen_random_uuid(), $1, 'USER', $2, $3, '{"source":"verify"}')`,
        [tenantB, userB, action],
      );
    }
    const auditChain = await app.query<{ ok: boolean; checked: string }>(
      `SELECT * FROM app_verify_audit_chain($1)`,
      [tenantB],
    );
    check(
      'B12 audit hash chain verifies (3 events)',
      auditChain.rows[0]?.ok === true && Number(auditChain.rows[0].checked) === 3,
    );
    const crossVerify = await app.query<{ checked: string }>(
      `SELECT * FROM app_verify_audit_chain($1)`,
      [tenantA],
    );
    check(
      "B13 chain verifier cannot read another tenant's ledger",
      Number(crossVerify.rows[0]?.checked) === 0,
    );

    const approvedEdit = await expectError(app, () =>
      app.query(`UPDATE purpose_versions SET description = 'changed' WHERE id = $1`, [
        purposeVersion,
      ]),
    );
    check(
      'B14 approved purpose version is immutable',
      approvedEdit === '23000',
      `code=${approvedEdit}`,
    );

    const resolved = await app.query<{ tenant_id: string; application_id: string }>(
      `SELECT * FROM app_resolve_site_key($1)`,
      [siteKeyA],
    );
    check(
      'B15 public site-key resolver returns only tenant + application ids',
      resolved.rowCount === 1 &&
        resolved.rows[0]!.tenant_id === tenantA &&
        resolved.rows[0]!.application_id === appA,
    );

    let platformRead: string | null = null;
    try {
      await platform.query(`SELECT 1 FROM consent_events LIMIT 1`);
    } catch (err) {
      platformRead = (err as { code?: string }).code ?? 'UNKNOWN';
    }
    check(
      'B16 platform role is denied tenant consent data',
      platformRead === '42501',
      `code=${platformRead}`,
    );
  } finally {
    await app.query('ROLLBACK').catch(() => undefined);
    await auth.query(`DELETE FROM users WHERE id IN ($1, $2)`, [userA, userB]);
  }
}

/**
 * Proves the verifier detects tampering: as the local superuser, bypass triggers,
 * alter one stored audit row and expect the chain check to flag exactly that row. Rolled back.
 */
async function tamperDetectionCheck(owner: pg.Client): Promise<void> {
  const tenant = randomUUID();
  await owner.query('BEGIN');
  try {
    await owner.query(
      `INSERT INTO tenants (id, slug, name, status, provisioning_key, created_by_id, created_at, updated_at)
       VALUES ($1, $2, 'Tamper Test', 'PROVISIONED', $3, $1, now(), now())`,
      [tenant, `tamper-${tenant}`, `prov-${tenant}`],
    );
    for (const action of ['a.one', 'a.two', 'a.three']) {
      await owner.query(
        `INSERT INTO audit_events (id, tenant_id, actor_type, action) VALUES (gen_random_uuid(), $1, 'SYSTEM', $2)`,
        [tenant, action],
      );
    }
    const before = await owner.query<{ ok: boolean }>(`SELECT * FROM app_verify_audit_chain($1)`, [
      tenant,
    ]);
    await owner.query(`SET LOCAL session_replication_role = replica`);
    await owner.query(
      `UPDATE audit_events SET action = 'a.forged' WHERE tenant_id = $1 AND seq = 2`,
      [tenant],
    );
    await owner.query(`SET LOCAL session_replication_role = origin`);
    const after = await owner.query<{ ok: boolean; first_bad_seq: string }>(
      `SELECT * FROM app_verify_audit_chain($1)`,
      [tenant],
    );
    check(
      'B17 tampering with a stored audit event is detected at the altered row',
      before.rows[0]?.ok === true &&
        after.rows[0]?.ok === false &&
        Number(after.rows[0].first_bad_seq) === 2,
    );
  } finally {
    await owner.query('ROLLBACK');
  }
}

/**
 * Support-access grants: the platform role may only file a REQUEST, and only as active staff.
 * Uses a committed synthetic tenant + staff member (removed in finally); every attempt runs in a
 * rolled-back transaction.
 */
async function supportGrantChecks(owner: pg.Client, platform: pg.Client): Promise<void> {
  const user = randomUUID();
  const outsider = randomUUID();
  const tenant = randomUUID();
  const now = new Date();
  for (const id of [user, outsider]) {
    await owner.query(
      `INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES ($1, 'Verify Test', $2, true, $3, $3)`,
      [id, `verify-${id}@example.invalid`, now],
    );
  }
  try {
    await owner.query(
      `INSERT INTO tenants (id, slug, name, status, provisioning_key, created_by_id, created_at, updated_at)
       VALUES ($1, $2, 'Verify Grants', 'ACTIVE', $3, $4, now(), now())`,
      [tenant, `verify-grants-${tenant}`, `prov-${tenant}`, user],
    );
    await owner.query(
      `INSERT INTO platform_staff (id, user_id, role, is_active, created_at, updated_at) VALUES (gen_random_uuid(), $1, 'SUPPORT', true, now(), now())`,
      [user],
    );

    const attempt = async (
      asUser: string,
      columns: string,
      values: string,
    ): Promise<string | null> => {
      await platform.query('BEGIN');
      try {
        await platform.query(`SELECT set_config('app.user_id', $1, true)`, [asUser]);
        await platform.query(
          `INSERT INTO support_access_grants (id, tenant_id, staff_user_id, reason, requested_duration_minutes${columns})
           VALUES (uuidv7(), $1, $2, 'synthetic verification reason', 30${values})`,
          [tenant, asUser],
        );
        return null;
      } catch (err) {
        return (err as { code?: string }).code ?? 'UNKNOWN';
      } finally {
        await platform.query('ROLLBACK');
      }
    };

    const plain = await attempt(user, '', '');
    const preApproved = await attempt(
      user,
      ', status, starts_at, expires_at',
      ", 'APPROVED', now(), now() + interval '1 hour'",
    );
    const writable = await attempt(user, ', allow_write', ', true');
    const notStaff = await attempt(outsider, '', '');
    check(
      'B18 platform staff can file a read-only REQUEST for support access',
      plain === null,
      `code=${plain}`,
    );
    check(
      'B19 platform role cannot insert a pre-approved or writable grant (42501)',
      preApproved === '42501' && writable === '42501',
      `approved=${preApproved} writable=${writable}`,
    );
    check(
      'B20 a user who is not active platform staff cannot file a request (42501)',
      notStaff === '42501',
      `code=${notStaff}`,
    );
  } finally {
    await owner.query(`DELETE FROM support_access_grants WHERE tenant_id = $1`, [tenant]);
    await owner.query(`DELETE FROM platform_staff WHERE user_id = $1`, [user]);
    await owner.query(`DELETE FROM tenants WHERE id = $1`, [tenant]);
    await owner.query(`DELETE FROM users WHERE id IN ($1, $2)`, [user, outsider]);
  }
}

/**
 * PR 2 follow-up: with a tenant context the application role may only start a TRIALING
 * subscription on a trial plan (RESTRICTIVE policy tenant_trial_only_insert). Uses a committed
 * synthetic tenant and two INACTIVE plans (so onboarding never picks them), removed in finally;
 * every attempt runs in a rolled-back transaction.
 */
async function trialOnlySubscriptionCheck(owner: pg.Client, app: pg.Client): Promise<void> {
  const user = randomUUID();
  const tenant = randomUUID();
  const trialPlan = randomUUID();
  const paidPlan = randomUUID();
  const now = new Date();
  await owner.query(
    `INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES ($1, 'Verify Test', $2, true, $3, $3)`,
    [user, `verify-${user}@example.invalid`, now],
  );
  try {
    await owner.query(
      `INSERT INTO tenants (id, slug, name, status, provisioning_key, created_by_id, created_at, updated_at)
       VALUES ($1, $2, 'Verify Trial Only', 'ACTIVE', $3, $4, now(), now())`,
      [tenant, `verify-trial-${tenant}`, `prov-${tenant}`, user],
    );
    for (const [id, trial] of [
      [trialPlan, true],
      [paidPlan, false],
    ] as const) {
      await owner.query(
        `INSERT INTO plans (id, code, name, is_trial, trial_days, is_active, created_at, updated_at)
         VALUES ($1, $2, 'Verify', $3, $4, false, now(), now())`,
        [id, `VERIFY-${id}`, trial, trial ? 14 : null],
      );
    }
    const attempt = async (status: string, planId: string): Promise<string | null> => {
      await app.query('BEGIN');
      try {
        await app.query(
          `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`,
          [tenant, user],
        );
        await app.query(
          `INSERT INTO subscriptions (id, tenant_id, plan_id, status, starts_at, created_at, updated_at)
           VALUES (uuidv7(), $1, $2, $3::"SubscriptionStatus", now(), now(), now())`,
          [tenant, planId, status],
        );
        return null;
      } catch (err) {
        return (err as { code?: string }).code ?? 'UNKNOWN';
      } finally {
        await app.query('ROLLBACK');
      }
    };
    const activePaid = await attempt('ACTIVE', paidPlan);
    const activeTrialPlan = await attempt('ACTIVE', trialPlan);
    const trialingPaid = await attempt('TRIALING', paidPlan);
    const trialingTrial = await attempt('TRIALING', trialPlan);
    check(
      'B22 a tenant context cannot insert an ACTIVE subscription or a trial on a paid plan (42501)',
      activePaid === '42501' && activeTrialPlan === '42501' && trialingPaid === '42501',
      `activePaid=${activePaid} activeTrialPlan=${activeTrialPlan} trialingPaid=${trialingPaid}`,
    );
    check(
      'B23 a tenant context may still start a TRIALING subscription on a trial plan',
      trialingTrial === null,
      `code=${trialingTrial}`,
    );
  } finally {
    await owner.query(`DELETE FROM subscriptions WHERE tenant_id = $1`, [tenant]);
    await owner.query(`DELETE FROM plans WHERE id IN ($1, $2)`, [trialPlan, paidPlan]);
    await owner.query(`DELETE FROM tenants WHERE id = $1`, [tenant]);
    await owner.query(`DELETE FROM users WHERE id = $1`, [user]);
  }
}

/** Platform ledger: same proof as B17 for the cross-tenant staff ledger. Rolled back. */
async function platformTamperCheck(owner: pg.Client): Promise<void> {
  await owner.query('BEGIN');
  try {
    for (const action of ['verify.one', 'verify.two', 'verify.three']) {
      await owner.query(
        `INSERT INTO platform_audit_events (id, actor_type, action) VALUES (uuidv7(), 'SYSTEM', $1)`,
        [action],
      );
    }
    const before = await owner.query<{ ok: boolean }>(
      `SELECT * FROM app_verify_platform_audit_chain()`,
    );
    const target = await owner.query<{ seq: string }>(
      `SELECT seq FROM platform_audit_events WHERE action = 'verify.two' ORDER BY seq DESC LIMIT 1`,
    );
    await owner.query(`SET LOCAL session_replication_role = replica`);
    await owner.query(`UPDATE platform_audit_events SET action = 'verify.forged' WHERE seq = $1`, [
      target.rows[0]!.seq,
    ]);
    await owner.query(`SET LOCAL session_replication_role = origin`);
    const after = await owner.query<{ ok: boolean; first_bad_seq: string }>(
      `SELECT * FROM app_verify_platform_audit_chain()`,
    );
    check(
      'B21 tampering with a stored platform audit event is detected at the altered row',
      before.rows[0]?.ok === true &&
        after.rows[0]?.ok === false &&
        after.rows[0].first_bad_seq === target.rows[0]!.seq,
    );
  } finally {
    await owner.query('ROLLBACK');
  }
}

/** Catalogue immutability and assessment pinning (compliance engine). Everything is rolled back. */
async function catalogueChecks(owner: pg.Client): Promise<void> {
  await owner.query('BEGIN');
  try {
    const fw = await owner.query<{ id: string }>(
      `INSERT INTO regulatory_frameworks (id, code, name) VALUES (uuidv7(), $1, 'Synthetic') RETURNING id`,
      [`VERIFY-FW-${randomBytes(4).toString('hex')}`],
    );
    const ver = await owner.query<{ id: string }>(
      `INSERT INTO catalogue_versions (id, framework_id, version, legal_source_note)
       VALUES (uuidv7(), $1, '1', 'Synthetic') RETURNING id`,
      [fw.rows[0]!.id],
    );
    const versionId = ver.rows[0]!.id;
    const req = await owner.query<{ id: string }>(
      `INSERT INTO requirements (id, catalogue_version_id, reference, title, summary, source_citation, condition_keys)
       VALUES (uuidv7(), $1, 'TEST-REQ-1', 'Synthetic', 'Synthetic', 'Synthetic', '{}') RETURNING id`,
      [versionId],
    );
    const user = await owner.query<{ id: string }>(
      `INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
       VALUES (uuidv7(), 'Synthetic', $1, true, now(), now()) RETURNING id`,
      [`verify-catalogue-${randomBytes(4).toString('hex')}@example.invalid`],
    );
    const insertDefinition = (code: string) =>
      owner.query(
        `INSERT INTO control_definitions (id, catalogue_version_id, code, title, description, category, evidence_criteria, condition_keys)
         VALUES (uuidv7(), $1, $2, 'Synthetic', 'Synthetic', 'TEST', '[]', '{}')`,
        [versionId, code],
      );

    check(
      'D1 a DRAFT catalogue version accepts content',
      (await expectError(owner, () => insertDefinition('TEST-CTL-1'))) === null,
    );
    check(
      'D2 a catalogue version cannot be approved without an approver',
      (await expectError(owner, () =>
        owner.query(`UPDATE catalogue_versions SET status = 'APPROVED' WHERE id = $1`, [versionId]),
      )) !== null,
    );
    await owner.query(
      `UPDATE catalogue_versions SET status = 'APPROVED', approved_by_id = $2, approved_at = now() WHERE id = $1`,
      [versionId, user.rows[0]!.id],
    );
    check(
      'D3 an approved catalogue version rejects new, changed and deleted content',
      (await expectError(owner, () => insertDefinition('TEST-CTL-2'))) !== null &&
        (await expectError(owner, () =>
          owner.query(`UPDATE requirements SET title = 'changed' WHERE id = $1`, [req.rows[0]!.id]),
        )) !== null &&
        (await expectError(owner, () =>
          owner.query(`DELETE FROM requirements WHERE id = $1`, [req.rows[0]!.id]),
        )) !== null,
    );
    check(
      'D4 an approved catalogue version cannot be edited, reverted to DRAFT or deleted',
      (await expectError(owner, () =>
        owner.query(`UPDATE catalogue_versions SET legal_source_note = 'x' WHERE id = $1`, [
          versionId,
        ]),
      )) !== null &&
        (await expectError(owner, () =>
          owner.query(`UPDATE catalogue_versions SET status = 'DRAFT' WHERE id = $1`, [versionId]),
        )) !== null &&
        (await expectError(owner, () =>
          owner.query(`DELETE FROM catalogue_versions WHERE id = $1`, [versionId]),
        )) !== null,
    );

    // An assessment may pin an approved version only.
    const draft = await owner.query<{ id: string }>(
      `INSERT INTO catalogue_versions (id, framework_id, version, legal_source_note)
       VALUES (uuidv7(), $1, '2', 'Synthetic') RETURNING id`,
      [fw.rows[0]!.id],
    );
    const tenant = await owner.query<{ id: string }>(
      `INSERT INTO tenants (id, slug, name, status, provisioning_key, created_by_id, created_at, updated_at)
       VALUES (uuidv7(), $1, 'Verify Tenant', 'PROVISIONED', $2, $3, now(), now()) RETURNING id`,
      [
        `verify-catalogue-${randomBytes(4).toString('hex')}`,
        `prov-${randomBytes(6).toString('hex')}`,
        user.rows[0]!.id,
      ],
    );
    const insertAssessment = (catalogueId: string) =>
      owner.query(
        `INSERT INTO assessments (id, tenant_id, catalogue_version_id, type, title, started_by_id, updated_at)
         VALUES (uuidv7(), $1, $2, 'DPDP_READINESS', 'Synthetic', $3, now())`,
        [tenant.rows[0]!.id, catalogueId, user.rows[0]!.id],
      );
    check(
      'D5 an assessment can pin an approved catalogue version but not a draft one',
      (await expectError(owner, () => insertAssessment(draft.rows[0]!.id))) !== null &&
        (await expectError(owner, () => insertAssessment(versionId))) === null,
    );

    // Control separation of duties (trg_controls_review_guard). The trigger reads the session user
    // (app.user_id), which is set here as withTenant sets it, inside this rolled-back transaction.
    const tenantId = tenant.rows[0]!.id;
    const adminId = user.rows[0]!.id;
    const officer = await owner.query<{ id: string }>(
      `INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
       VALUES (uuidv7(), 'Synthetic', $1, true, now(), now()) RETURNING id`,
      [`verify-officer-${randomBytes(4).toString('hex')}@example.invalid`],
    );
    const officerId = officer.rows[0]!.id;
    for (const [userId, role] of [
      [adminId, 'CLIENT_ADMIN'],
      [officerId, 'PRIVACY_OFFICER'],
    ]) {
      await owner.query(
        `INSERT INTO memberships (id, tenant_id, user_id, role, status, updated_at)
         VALUES (uuidv7(), $1, $2, $3, 'ACTIVE', now())`,
        [tenantId, userId, role],
      );
    }
    const assessment = await owner.query<{ id: string }>(
      `SELECT id FROM assessments WHERE tenant_id = $1 AND catalogue_version_id = $2`,
      [tenantId, versionId],
    );
    const definition = await owner.query<{ id: string }>(
      `SELECT id FROM control_definitions WHERE catalogue_version_id = $1 AND code = 'TEST-CTL-1'`,
      [versionId],
    );
    const insertControl = (status: string) =>
      owner.query<{ id: string }>(
        `INSERT INTO controls (id, tenant_id, assessment_id, control_definition_id, applicability, status, verified_at, updated_at)
         VALUES (uuidv7(), $1, $2, $3, 'APPLICABLE', $4::text::"ControlStatus", CASE WHEN $4::text = 'VERIFIED' THEN now() END, now())
         RETURNING id`,
        [tenantId, assessment.rows[0]!.id, definition.rows[0]!.id, status],
      );
    const asUser = (userId: string) =>
      owner.query(`SELECT set_config('app.user_id', $1, true)`, [userId]);
    const setStatus = (id: string, status: string) =>
      owner.query(
        `UPDATE controls SET status = $2::text::"ControlStatus", verified_at = CASE WHEN $2::text = 'VERIFIED' THEN now() END WHERE id = $1`,
        [id, status],
      );
    check(
      'D6 a control cannot be created VERIFIED: it is verified only through review',
      (await expectError(owner, () => insertControl('VERIFIED'))) !== null,
    );
    const control = (await insertControl('UNKNOWN')).rows[0]!.id;
    await asUser(adminId);
    await setStatus(control, 'IN_REVIEW');
    check(
      'D7 with two approvers the person who submitted a control cannot verify it (direct UPDATE)',
      (await expectError(owner, () => setStatus(control, 'VERIFIED'))) !== null,
    );
    await asUser(officerId);
    const verifiedByOther =
      (await expectError(owner, () => setStatus(control, 'VERIFIED'))) === null;
    const recorded = await owner.query<{ s: string; v: string; self: boolean }>(
      `SELECT review_submitted_by_id AS s, verified_by_id AS v, self_verified AS self FROM controls WHERE id = $1`,
      [control],
    );
    check(
      'D8 another approver verifies it; the database records who submitted and who verified',
      verifiedByOther &&
        recorded.rows[0]?.s === adminId &&
        recorded.rows[0]?.v === officerId &&
        recorded.rows[0]?.self === false,
    );
  } finally {
    await owner.query('ROLLBACK');
  }
}

/**
 * M15/M16 reminder discovery (D2): app_case_due_candidates() is the second cross-tenant discovery function
 * after D1's and D3's. It is SECURITY DEFINER with a fixed search_path, executable by dpdp_app only (never
 * PUBLIC, never the auth or platform roles), returns uuid, text and timestamp columns only (ids, kinds and
 * due dates, nothing from a case), and lists live tenants only, exactly like app_active_tenant_ids():
 * a SUSPENDED, CLOSED or PENDING_VERIFICATION tenant refuses writes, so a reminder job there could only fail.
 * The behaviour (a suspended tenant's overdue case is not returned) is tested in
 * packages/database/test/case-due-candidates.test.ts.
 */
async function caseDiscoveryChecks(owner: pg.Client): Promise<void> {
  const q = await owner.query<{
    n: string;
    app: boolean;
    auth: boolean;
    platform: boolean;
    pub: boolean;
    definer: boolean;
    search_path: string | null;
    result_types: string[];
    live_only: boolean;
  }>(
    `SELECT count(*) OVER () AS n,
            has_function_privilege('dpdp_app', p.oid, 'EXECUTE') AS app,
            has_function_privilege('dpdp_auth', p.oid, 'EXECUTE') AS auth,
            has_function_privilege('dpdp_platform', p.oid, 'EXECUTE') AS platform,
            has_function_privilege('public', p.oid, 'EXECUTE') AS pub,
            p.prosecdef AS definer,
            (SELECT substr(c, length('search_path=') + 1) FROM unnest(p.proconfig) c
              WHERE c LIKE 'search_path=%') AS search_path,
            coalesce((SELECT array_agg(format_type(t.type_oid, NULL))
               FROM unnest(p.proallargtypes, p.proargmodes) AS t(type_oid, mode)
              WHERE t.mode = 't'), ARRAY[]::text[]) AS result_types,
            (length(p.prosrc) - length(replace(p.prosrc, 't.status IN (''PROVISIONED'', ''CONFIGURING'', ''ACTIVE'', ''OFFBOARDING'')', '')))
              = 2 * length('t.status IN (''PROVISIONED'', ''CONFIGURING'', ''ACTIVE'', ''OFFBOARDING'')')
              AND p.prosrc NOT LIKE '%SUSPENDED%' AND p.prosrc NOT LIKE '%<> ''CLOSED''%' AS live_only
       FROM pg_proc p
      WHERE p.proname = 'app_case_due_candidates' AND p.pronamespace = 'public'::regnamespace`,
  );
  const r = q.rows[0];
  check(
    'S18 app_case_due_candidates() is SECURITY DEFINER with a fixed search_path, executable by dpdp_app only (never PUBLIC), returns only uuid, text and timestamp columns and lists live tenants only (not SUSPENDED, CLOSED or PENDING_VERIFICATION)',
    r !== undefined &&
      Number(r.n) === 1 &&
      r.definer &&
      r.search_path === 'public, pg_temp' &&
      r.app &&
      !r.auth &&
      !r.platform &&
      !r.pub &&
      r.result_types.length > 0 &&
      r.result_types.every((t) => ['uuid', 'text', 'timestamp without time zone'].includes(t)) &&
      r.live_only,
    JSON.stringify(r),
  );
}

async function main(): Promise<void> {
  const owner = new pg.Client({ connectionString: requireEnv('DATABASE_MIGRATION_URL') });
  const app = new pg.Client({ connectionString: requireEnv('DATABASE_URL') });
  const auth = new pg.Client({ connectionString: requireEnv('DATABASE_AUTH_URL') });
  const platform = new pg.Client({ connectionString: requireEnv('DATABASE_PLATFORM_URL') });
  await Promise.all([owner.connect(), app.connect(), auth.connect(), platform.connect()]);

  try {
    await structuralChecks(owner);
    await behaviouralChecks(app, auth, platform);
    await supportGrantChecks(owner, platform);
    await trialOnlySubscriptionCheck(owner, app);
    await catalogueChecks(owner);
    await caseDiscoveryChecks(owner);
    if (
      (
        await owner.query<{ s: boolean }>(
          `SELECT rolsuper AS s FROM pg_roles WHERE rolname = current_user`,
        )
      ).rows[0]?.s
    ) {
      await tamperDetectionCheck(owner);
      await platformTamperCheck(owner);
    }
    const leftovers = await owner.query<{ t: number; u: number }>(
      `SELECT (SELECT count(*) FROM tenants WHERE slug LIKE 'verify-%' OR slug LIKE 'tamper-%')::int AS t,
              (SELECT count(*) FROM users WHERE email LIKE 'verify-%@example.invalid')::int AS u`,
    );
    check(
      'C1 verification left no test data behind',
      leftovers.rows[0]?.t === 0 && leftovers.rows[0]?.u === 0,
    );
  } finally {
    await Promise.all([owner.end(), app.end(), auth.end(), platform.end()]);
  }

  let failed = 0;
  for (const r of results) {
    if (!r.ok) failed += 1;
    console.log(
      `${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${!r.ok && r.detail ? `  [${r.detail}]` : ''}`,
    );
  }
  console.log(`\n${results.length - failed}/${results.length} checks passed.`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
