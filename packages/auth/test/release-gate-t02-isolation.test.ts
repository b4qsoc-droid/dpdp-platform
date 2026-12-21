/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are dynamic JSON checked field by field */
/**
 * T02 release gate: tenant isolation across EVERY implemented /api/v1 operation.
 *
 * The operation list is read from docs/openapi.yaml (`x-status: implemented`), so a new route is swept
 * automatically; `test/support/route-cases.ts` supplies a valid request for each and says which ids it takes.
 * Two real workspaces, A and B, each with a CLIENT_ADMIN who has every module. B then calls every
 * operation with A's real ids (and with random ids, for comparison):
 *
 * - a workspace route that names an object in its path answers B with 404 `not_found`, exactly as it
 *   answers a random id (no existence leak), while A's own admin gets the object (the ids are real);
 * - a workspace route without path ids answers B with nothing of A's in the body, even with A's ids in
 *   every uuid query parameter of the contract, in the cursor and as `tenant_id`; ids of A in a request
 *   body get the same answer as random ids;
 * - a platform route is refused to B (403 `not_platform_staff`);
 * - and afterwards nothing of A has changed (rows, statuses, audit and outbox counts).
 *
 * Role changes and revocation take effect on the very next request (no re-login). Synthetic data only.
 */
import { createHash, randomUUID } from 'node:crypto';
import { withTenantJob } from '@dpdp/database';
import {
  seedMembership,
  seedPlatformStaff,
  seedUser,
  type OwnerClient,
} from '@dpdp/database/test-support';
import { recordScanResult } from '../../governance/src/index.js';
import { createMemoryStorage, type MemoryStorage } from '@dpdp/storage';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { loadAuthEnv } from '../src/env.js';
import { ROLE_GRANTS, type Action, type ModuleKey } from '../src/rbac.js';
import { createAuthServer, type AuthServer } from '../src/server.js';
import {
  Browser,
  extractUrl,
  governanceRoutes,
  ownerClient,
  selectTenant,
  waitForEmail,
} from './support/helpers.js';
import {
  CURSOR_IDS,
  QUERY_IDS,
  REQUESTS,
  implementedOperations,
  randomIds,
  urlFor,
  type ContractOperation,
  type Ids,
} from './support/route-cases.js';
import { call, harness, seedAssessment, type Actor, type Workspace } from './support/tenants.js';

let server: AuthServer;
let owner: OwnerClient;
let storage: MemoryStorage;
const h = harness(
  () => server,
  () => owner,
);

let a: Workspace;
let b: Workspace;
let idsA: Ids;
let idsB: Ids;
let inviteTokenA: string;
let staff: Actor;
let templateId: string;

const operations = implementedOperations();
const routeAuth = (op: ContractOperation): string => {
  const route = server.routes.find(
    (r) =>
      r.method === op.method &&
      r.path.replace(/^\/api\/v1/, '').replace(/:([A-Za-z]+)/g, '{$1}') === op.path,
  );
  if (!route) throw new Error(`${op.key} is in the contract but not served`);
  return route.auth;
};

const PDF = new TextEncoder().encode('%PDF-1.7\n% synthetic release-gate file\n%%EOF\n');

/** A SYNTHETIC template (no placeholders), imported and approved by a SUPER_ADMIN. */
async function approvedTemplate(): Promise<string> {
  const grc = await h.person('gate-grc', true);
  await seedPlatformStaff(owner, grc.userId, 'SUPER_ADMIN');
  const imported = await call(grc, 'POST', '/api/v1/admin/templates', {
    code: `TEST-TEMPLATE-GATE-${randomUUID().slice(0, 6)}`,
    title: 'TEST-TEMPLATE-GATE',
    category: 'TEST_CATEGORY',
    description: 'Synthetic template for the release gate.',
    body: '# TEST-TEMPLATE heading\n\nSynthetic text.\n',
  });
  expect(imported.status, JSON.stringify(imported.body)).toBe(201);
  const approved = await call(
    grc,
    'POST',
    `/api/v1/admin/templates/versions/${imported.body.version.id}/approve`,
    { confirm_grc_approval: true },
  );
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  return imported.body.template.id;
}

/** A document generated from the template, approved, with one queued PDF export. */
async function exportedDocument(ws: Workspace): Promise<{ document: string; exportId: string }> {
  const doc = await call(ws.admin, 'POST', '/api/v1/documents', { template_id: templateId });
  expect(doc.status, JSON.stringify(doc.body)).toBe(201);
  const id = doc.body.id as string;
  expect((await call(ws.admin, 'POST', `/api/v1/documents/${id}/submit`)).status).toBe(200);
  const approved = await call(ws.admin, 'POST', `/api/v1/documents/${id}/approve`, {
    confirm_self_approval: true,
  });
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  const exp = await call(ws.admin, 'POST', `/api/v1/documents/${id}/exports`, { format: 'PDF' });
  expect(exp.status, JSON.stringify(exp.body)).toBe(202);
  return { document: id, exportId: exp.body.id };
}

/** An approved, CLEAN uploaded document, made through the API. */
async function approvedUpload(ws: Workspace): Promise<string> {
  const up = await call(ws.admin, 'POST', '/api/v1/documents/uploads', {
    title: 'TEST gate document',
    document_type: 'TEST_TYPE',
    file: { file_name: 'gate.pdf', content_type: 'application/pdf', size_bytes: PDF.byteLength },
  });
  expect(up.status, JSON.stringify(up.body)).toBe(201);
  const document = up.body.document.id as string;
  const version = await owner.documentVersion.findFirstOrThrow({
    where: { documentId: document, version: 1 },
    include: { fileObject: true },
  });
  storage.seed({ bucket: version.fileObject!.bucket, key: version.fileObject!.objectKey }, PDF);
  const done = await call(
    ws.admin,
    'POST',
    `/api/v1/documents/${document}/versions/1/upload-complete`,
  );
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  // The scanner's verdict (the worker's scan job is covered in apps/worker/test/files.test.ts).
  await owner.fileObject.update({
    where: { id: version.fileObject!.id },
    data: { scanStatus: 'CLEAN', scannedAt: new Date() },
  });
  expect((await call(ws.admin, 'POST', `/api/v1/documents/${document}/submit`)).status).toBe(200);
  const approved = await call(ws.admin, 'POST', `/api/v1/documents/${document}/approve`, {
    confirm_self_approval: true,
  });
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  return document;
}

/** One governance object of each kind, made through the API (the evidence is a scanned file). */
async function governanceObjects(ws: Workspace, control: string) {
  const post = async (path: string, body: unknown): Promise<any> => {
    const res = await call(ws.admin, 'POST', `/api/v1/${path}`, body, {
      'idempotency-key': `gate-${randomUUID()}`,
    });
    expect([200, 201], `${path} ${JSON.stringify(res.body)}`).toContain(res.status);
    return res.body;
  };
  const made = async (path: string, body: unknown): Promise<string> => (await post(path, body)).id;
  const name = () => `TEST ${ws.tenantId.slice(0, 8)} ${randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();

  const purpose = await owner.purpose.create({
    data: { tenantId: ws.tenantId, key: `gate-${randomUUID().slice(0, 8)}` },
  });
  const classification = await made('classifications', { name: name(), risk_level: 'LOW' });
  const dataAsset = await made('data-assets', { name: name(), asset_type: 'APPLICATION' });
  const vendor = await made('vendors', { name: name(), role: 'DATA_PROCESSOR' });
  const recipient = await made('recipients', { name: name(), recipient_type: 'DATA_PROCESSOR' });
  const ropa = await made('ropa', {
    name: name(),
    purpose_id: purpose.id,
    lawful_ground: 'CONSENT',
    data_asset_ids: [dataAsset],
  });
  const retentionRule = await made('retention', {
    name: name(),
    trigger: 'FROM_COLLECTION',
    retention_period_days: 30,
    legal_basis: 'TEST basis',
  });
  const legalHold = await made('legal-holds', {
    name: name(),
    reason: 'TEST reason',
    data_asset_id: dataAsset,
  });
  const risk = await made('risks', { title: name(), likelihood: 1, impact: 1 });
  const dpia = await made('dpias', { title: name() });
  const erasure = await made('erasure', {
    source: 'RETENTION_REVIEW',
    scope_description: 'TEST scope',
    retention_rule_id: retentionRule,
  });
  const incident = await made('incidents', {
    title: name(),
    severity: 'LOW',
    detected_at: now,
    aware_at: now,
  });
  const incidentNotification = await made(`incidents/${incident}/notifications`, {
    audience: 'DATA_PRINCIPALS',
    kind: 'INTIMATION',
  });
  const audit = await made('audits', { title: name(), audit_type: 'INTERNAL' });
  const finding = await made('findings', {
    title: name(),
    description: 'TEST',
    severity: 'LOW',
    audit_id: audit,
  });
  const dataFlow = await made('data-flows', {
    source_asset_id: dataAsset,
    recipient_id: recipient,
    data_description: 'TEST data',
  });

  const upload = await post('evidence/uploads', {
    file_name: 'gate.pdf',
    size_bytes: PDF.byteLength,
    sha256: createHash('sha256').update(PDF).digest('hex'),
  });
  const file = await owner.fileObject.findUniqueOrThrow({ where: { id: upload.file_object_id } });
  storage.seed({ bucket: file.bucket, key: file.objectKey }, PDF);
  const evidence = await made('evidence', {
    title: name(),
    evidence_type: 'FILE',
    file_object_id: file.id,
    source: 'TEST',
    collected_at: now,
    links: [{ control_id: control }],
  });
  // The scanner's verdict, recorded as the worker records it, so the file can be downloaded.
  await withTenantJob(
    { tenantId: ws.tenantId, requestId: randomUUID(), triggeredBy: null },
    (db, ctx) => recordScanResult(db, ctx, storage, file.id, 'CLEAN'),
  );

  return {
    purpose: purpose.id,
    classification,
    dataAsset,
    vendor,
    recipient,
    ropa,
    retentionRule,
    legalHold,
    risk,
    dpia,
    erasure,
    incident,
    incidentNotification,
    audit,
    finding,
    dataFlow,
    evidence,
  };
}

/** Real objects of every kind the contract's paths, queries and bodies can name. */
async function objectsOf(ws: Workspace): Promise<Ids> {
  const member = await seedUser(owner);
  const membership = await seedMembership(owner, ws.tenantId, member.id, 'CONSULTANT');
  const department = await owner.department.create({
    data: { tenantId: ws.tenantId, name: `TEST dept ${randomUUID().slice(0, 6)}` },
  });
  const inviteEmail = `gate-invitee-${randomUUID().slice(0, 8)}@example.test`;
  const invited = await call(ws.admin, 'POST', '/api/v1/users/invite', {
    email: inviteEmail,
    role: 'AUDITOR',
  });
  expect(invited.status, JSON.stringify(invited.body)).toBe(201);
  const grant = await call(staff, 'POST', `/api/v1/admin/tenants/${ws.tenantId}/support-access`, {
    reason: 'TEST gate support reason',
    duration_minutes: 30,
  });
  expect(grant.status, JSON.stringify(grant.body)).toBe(201);
  const notification = await owner.notification.create({
    data: {
      tenantId: ws.tenantId,
      channel: 'IN_APP',
      recipientUserId: ws.admin.userId,
      templateKey: 'trial_ending',
      subjectLine: 'Your trial ends soon',
      payload: { link: '/settings/subscription' },
      status: 'SENT',
      sentAt: new Date(),
      dedupeKey: `gate:${randomUUID()}`,
    },
  });
  const seeded = await seedAssessment(owner, ws.tenantId, ws.admin.userId, ['UNKNOWN', 'GAP']);
  const gen = await call(
    ws.admin,
    'POST',
    `/api/v1/assessments/${seeded.assessmentId}/tasks/generate`,
  );
  expect(gen.status, JSON.stringify(gen.body)).toBe(200);
  const task = await owner.task.findFirstOrThrow({ where: { tenantId: ws.tenantId } });
  expect((await call(ws.admin, 'POST', '/api/v1/readiness/snapshot')).status).toBe(201);
  const snapshot = await owner.readinessResult.findFirstOrThrow({
    where: { tenantId: ws.tenantId },
  });
  const fileDocument = await approvedUpload(ws);
  const exported = await exportedDocument(ws);
  const report = await call(ws.admin, 'POST', '/api/v1/reports', { type: 'TASKS' });
  expect(report.status, JSON.stringify(report.body)).toBe(202);
  return {
    tenant: ws.tenantId,
    user: ws.admin.userId,
    membership: membership.id,
    invitation: invited.body.id,
    grant: grant.body.id,
    notification: notification.id,
    department: department.id,
    assessment: seeded.assessmentId,
    control: seeded.controls[0]!,
    task: task.id,
    readinessSnapshot: snapshot.id,
    document: exported.document,
    documentExport: exported.exportId,
    fileDocument,
    report: report.body.id,
    ...(await governanceObjects(ws, seeded.controls[0]!)),
    // (kept for the invitation-token check below)
    ...({ inviteEmail } as object),
  } as Ids & { inviteEmail: string };
}

/** Everything of a workspace a cross-tenant call could have changed. */
async function stateOf(tenantId: string) {
  const where = { tenantId };
  const [
    tenant,
    memberships,
    invitations,
    grants,
    notifications,
    assessments,
    controls,
    tasks,
    snapshots,
    documents,
    versions,
    files,
    reports,
    languages,
    subscriptions,
    overrides,
    audit,
    outbox,
  ] = await Promise.all([
    owner.tenant.findUniqueOrThrow({ where: { id: tenantId } }),
    owner.membership.findMany({ where, orderBy: { id: 'asc' } }),
    owner.invitation.findMany({ where, orderBy: { id: 'asc' } }),
    owner.supportAccessGrant.findMany({ where, orderBy: { id: 'asc' } }),
    owner.notification.findMany({ where, orderBy: { id: 'asc' } }),
    owner.assessment.findMany({ where, orderBy: { id: 'asc' } }),
    owner.control.findMany({ where, orderBy: { id: 'asc' } }),
    owner.task.findMany({ where, orderBy: { id: 'asc' } }),
    owner.readinessResult.count({ where }),
    owner.document.findMany({ where, orderBy: { id: 'asc' } }),
    owner.documentVersion.findMany({ where, orderBy: { id: 'asc' } }),
    owner.fileObject.findMany({ where, orderBy: { id: 'asc' } }),
    owner.reportSnapshot.findMany({ where, orderBy: { id: 'asc' } }),
    owner.tenantLanguage.findMany({ where, orderBy: { id: 'asc' } }),
    owner.subscription.findMany({ where, orderBy: { id: 'asc' } }),
    owner.entitlementOverride.findMany({ where, orderBy: { id: 'asc' } }),
    owner.auditEvent.findMany({
      where,
      orderBy: { seq: 'asc' },
      select: { seq: true, action: true, actorId: true, targetId: true },
    }),
    owner.outboxEvent.count({ where }),
  ]);
  const governance = await Promise.all(
    [
      owner.dataAsset.findMany({ where, orderBy: { id: 'asc' } }),
      owner.classification.findMany({ where, orderBy: { id: 'asc' } }),
      owner.processingActivity.findMany({ where, orderBy: { id: 'asc' } }),
      owner.recipient.findMany({ where, orderBy: { id: 'asc' } }),
      owner.dataFlow.findMany({ where, orderBy: { id: 'asc' } }),
      owner.retentionRule.findMany({ where, orderBy: { id: 'asc' } }),
      owner.legalHold.findMany({ where, orderBy: { id: 'asc' } }),
      owner.deletionTask.findMany({ where, orderBy: { id: 'asc' } }),
      owner.vendor.findMany({ where, orderBy: { id: 'asc' } }),
      owner.vendorContract.findMany({ where, orderBy: { id: 'asc' } }),
      owner.vendorAssessment.findMany({ where, orderBy: { id: 'asc' } }),
      owner.risk.findMany({ where, orderBy: { id: 'asc' } }),
      owner.dpia.findMany({ where, orderBy: { id: 'asc' } }),
      owner.incident.findMany({ where, orderBy: { id: 'asc' } }),
      owner.incidentAction.findMany({ where, orderBy: { id: 'asc' } }),
      owner.incidentNotification.findMany({ where, orderBy: { id: 'asc' } }),
      owner.evidence.findMany({ where, orderBy: { id: 'asc' } }),
      owner.evidenceLink.findMany({ where, orderBy: { id: 'asc' } }),
      owner.evidenceReview.findMany({ where, orderBy: { id: 'asc' } }),
      owner.audit.findMany({ where, orderBy: { id: 'asc' } }),
      owner.finding.findMany({ where, orderBy: { id: 'asc' } }),
      owner.purpose.findMany({ where, orderBy: { id: 'asc' } }),
    ].map((q) => q as Promise<unknown[]>),
  );
  return JSON.stringify(
    {
      governance,
      tenant,
      memberships,
      invitations,
      grants,
      notifications,
      assessments,
      controls,
      tasks,
      snapshots,
      documents,
      versions,
      files,
      reports,
      languages,
      subscriptions,
      overrides,
      audit,
      outbox,
    },
    (_k, v) => (typeof v === 'bigint' ? v.toString() : v),
  );
}

/** Every string by which a response could reveal workspace A. */
async function secretsOf(ids: Ids): Promise<string[]> {
  const users = await owner.membership.findMany({
    where: { tenantId: ids.tenant },
    select: { userId: true, user: { select: { email: true } } },
  });
  const tenant = await owner.tenant.findUniqueOrThrow({ where: { id: ids.tenant } });
  const own = Object.entries(ids)
    .filter(([k]) => k !== 'inviteEmail')
    .map(([, v]) => v as string);
  return [
    ...own,
    ...users.flatMap((u) => [u.userId, u.user.email]),
    (ids as Ids & { inviteEmail: string }).inviteEmail,
    tenant.slug,
    tenant.name,
  ];
}

beforeAll(async () => {
  owner = ownerClient();
  storage = createMemoryStorage();
  const env = loadAuthEnv({ ...process.env, NODE_ENV: 'test', REDIS_URL: inject('redisUrl') });
  server = createAuthServer({ env, storage, extraRoutes: governanceRoutes(storage) });
  const planId = (await h.plan(h.allModules())).id;
  staff = await h.person('gate-staff', true);
  await seedPlatformStaff(owner, staff.userId, 'SUPPORT');
  templateId = await approvedTemplate();
  a = await h.workspace(planId);
  b = await h.workspace(planId);
  idsA = await objectsOf(a);
  idsB = await objectsOf(b);
  const link = extractUrl(
    await waitForEmail((idsA as Ids & { inviteEmail: string }).inviteEmail, 'invited'),
  );
  inviteTokenA = link.searchParams.get('token')!;
});

afterAll(async () => {
  await server.close();
  await owner.$disconnect();
});

describe('T02: the route list comes from docs/openapi.yaml', () => {
  it('every implemented operation has a sweep request, and the table names no operation that is not served', () => {
    const keys = operations.map((o) => o.key).sort();
    const missing = keys.filter((k) => !(k in REQUESTS));
    expect(missing, 'add these operations to test/support/route-cases.ts').toEqual([]);
    expect(Object.keys(REQUESTS).sort()).toEqual(keys);
    expect(operations.length).toBeGreaterThan(80);
    for (const op of operations) routeAuth(op); // throws if the contract lists a route nobody serves
  });

  it('every uuid query parameter in the contract is swept with a tenant-owned id', () => {
    const uuidParams = new Set(
      operations.flatMap((o) =>
        o.queryParams.filter((p) => p.format === 'uuid').map((p) => p.name),
      ),
    );
    expect([...uuidParams].filter((p) => !(p in QUERY_IDS))).toEqual([]);
    const paginated = operations.filter(
      (o) => routeAuth(o) === 'tenant' && o.queryParams.some((p) => p.name === 'cursor'),
    );
    expect(paginated.map((o) => o.key).filter((k) => !(k in CURSOR_IDS))).toEqual([]);
  });
});

describe('T02: workspace B cannot reach workspace A through guessed ids', () => {
  let before: string;
  let secrets: string[];
  beforeAll(async () => {
    before = await stateOf(a.tenantId);
    secrets = await secretsOf(idsA);
  });

  const tenantOps = () => operations.filter((o) => routeAuth(o) === 'tenant');
  const withPathIds = () =>
    tenantOps().filter((o) => o.pathParams.length > 0 && !o.path.includes('{locale}'));

  it("every workspace route with an object id in its path: 404 for A's id, the same answer as a random id", async () => {
    const swept: string[] = [];
    for (const op of withPathIds()) {
      const crossReq = REQUESTS[op.key]!(idsA);
      const cross = await call(
        b.admin,
        op.method,
        urlFor(op, crossReq),
        crossReq.body,
        crossReq.headers,
      );
      const randomReq = REQUESTS[op.key]!(randomIds());
      const random = await call(
        b.admin,
        op.method,
        urlFor(op, randomReq),
        randomReq.body,
        randomReq.headers,
      );
      expect([cross.status, cross.body?.error?.code], op.key).toEqual([404, 'not_found']);
      expect([random.status, random.body?.error?.code], op.key).toEqual([404, 'not_found']);
      swept.push(op.key);
    }
    // Guard against a vacuous sweep: every family is in it.
    for (const family of [
      '/tenant/members/',
      '/tenant/invitations/',
      '/tenant/support-access/',
      '/tenant/notifications/',
      '/assessments/',
      '/controls/',
      '/tasks/',
      '/documents/',
      '/reports/',
      '/data-assets/',
      '/ropa/',
      '/retention/',
      '/vendors/',
      '/risks/',
      '/erasure/',
      '/incidents/',
      '/evidence/',
      '/audits/',
      '/findings/',
      '/data-flows/',
    ]) {
      expect(
        swept.some((k) => k.includes(family)),
        family,
      ).toBe(true);
    }
  });

  it("every workspace list and read without path ids: nothing of A in B's answer, even with A's ids in every filter, the cursor and tenant_id", async () => {
    for (const op of tenantOps().filter((o) => o.method === 'GET' && o.pathParams.length === 0)) {
      const query: Record<string, string> = { tenant_id: idsA.tenant, tenantId: idsA.tenant };
      for (const p of op.queryParams) {
        if (p.name === 'cursor') query.cursor = CURSOR_IDS[op.key]!(idsA);
        else if (p.format === 'uuid') query[p.name] = QUERY_IDS[p.name]!(idsA);
      }
      // A tenant id in the query is not a contract parameter; drop it if the route validates strictly.
      let res = await call(b.admin, 'GET', urlFor(op, { query }));
      if (res.status === 400) {
        delete query.tenant_id;
        delete query.tenantId;
        res = await call(b.admin, 'GET', urlFor(op, { query }));
      }
      expect([200, 404], `${op.key} ${JSON.stringify(res.body)}`).toContain(res.status);
      const text = JSON.stringify(res.body);
      for (const s of secrets) expect(text, `${op.key} leaks ${s}`).not.toContain(s);
      // And without A's ids, B sees its own data (the route works; the check above is not vacuous).
      const own = await call(b.admin, 'GET', urlFor(op, {}));
      expect(own.status, op.key).toBe(200);
    }
  });

  it("A's ids in a request body or query of a workspace write get the same answer as random ids, and land nowhere in A", async () => {
    // Writes without path ids create or act in B's own workspace. Their bodies and queries may name
    // other objects (department scope, control, assignee, owner, assessment): A's must count as unknown.
    for (const op of tenantOps().filter((o) => o.method !== 'GET' && o.pathParams.length === 0)) {
      const crossReq = REQUESTS[op.key]!(idsA);
      const randomReq = REQUESTS[op.key]!(randomIds());
      const cross = await call(
        b.admin,
        op.method,
        urlFor(op, crossReq),
        crossReq.body,
        crossReq.headers,
      );
      const random = await call(
        b.admin,
        op.method,
        urlFor(op, randomReq),
        randomReq.body,
        randomReq.headers,
      );
      expect(cross.status, `${op.key} ${JSON.stringify(cross.body)}`).toBe(random.status);
      expect(cross.body?.error?.code ?? null, op.key).toBe(random.body?.error?.code ?? null);
    }
    // Readiness snapshots name the assessment in the query.
    const snap = await call(
      b.admin,
      'POST',
      `/api/v1/readiness/snapshot?assessment_id=${idsA.assessment}`,
    );
    expect([snap.status, snap.body?.error?.code]).toEqual([404, 'not_found']);
    // B's own objects with A's ids in the body: linking A's control to B's document is refused like a random id.
    const link = (control: string) =>
      call(b.admin, 'PUT', `/api/v1/documents/${idsB.document}/controls`, {
        control_ids: [control],
      });
    const [crossLink, randomLink] = [await link(idsA.control), await link(randomUUID())];
    expect([crossLink.status, crossLink.body?.error?.code]).toEqual([
      randomLink.status,
      randomLink.body?.error?.code,
    ]);
    expect(crossLink.status).toBeGreaterThanOrEqual(400);
    const assign = (user: string) =>
      call(b.admin, 'PATCH', `/api/v1/controls/${idsB.control}`, { owner_user_id: user });
    const [crossAssign, randomAssign] = [await assign(idsA.user), await assign(randomUUID())];
    expect([crossAssign.status, crossAssign.body?.error?.code]).toEqual([
      randomAssign.status,
      randomAssign.body?.error?.code,
    ]);
    expect(crossAssign.status).toBeGreaterThanOrEqual(400);
  });

  it('language settings act only on the caller workspace (the locale is not an object of A)', async () => {
    for (const op of tenantOps().filter((o) => o.path.includes('{locale}'))) {
      const req = REQUESTS[op.key]!(idsA);
      const res = await call(b.admin, op.method, urlFor(op, req));
      expect(res.status, op.key).toBeLessThan(500);
    }
  });

  it('every platform route is refused to a workspace admin (403 not_platform_staff), with A in the path', async () => {
    for (const op of operations.filter((o) => routeAuth(o) === 'platform')) {
      const req = REQUESTS[op.key]!(idsA);
      const res = await call(b.admin, op.method, urlFor(op, req), req.body, req.headers);
      expect([res.status, res.body?.error?.code], op.key).toEqual([403, 'not_platform_staff']);
    }
  });

  it('session routes: B cannot select A, accept A’s invitation, or see A in /me', async () => {
    const selectA = await selectTenant(b.admin.browser, a.tenantId);
    const selectRandom = await selectTenant(b.admin.browser, randomUUID());
    // Selecting a workspace is refused like an unknown id: same status and code, nothing revealed.
    // (403, not 404: decided in routes.ts; staff without a grant get 404, see super-admin.test.ts.)
    expect([selectA.status, (selectA.body as any).error.code]).toEqual([
      selectRandom.status,
      (selectRandom.body as any).error.code,
    ]);
    expect(selectA.status).toBe(403);
    expect((await selectTenant(b.admin.browser, b.tenantId)).status).toBe(200);

    const acceptA = await call(b.admin, 'POST', '/api/v1/invitations/accept', {
      token: inviteTokenA,
    });
    const acceptRandom = await call(b.admin, 'POST', '/api/v1/invitations/accept', {
      token: 'b'.repeat(43),
    });
    expect([acceptA.status, acceptA.body.error.code]).toEqual([404, 'not_found']);
    expect([acceptRandom.status, acceptRandom.body.error.code]).toEqual([404, 'not_found']);

    const me = await call(b.admin, 'GET', '/api/v1/me');
    expect(me.status).toBe(200);
    for (const s of secrets) expect(JSON.stringify(me.body)).not.toContain(s);
  });

  it('afterwards nothing of A has changed: rows, statuses, audit rows and outbox count', async () => {
    expect(await stateOf(a.tenantId)).toBe(before);
    expect(
      await owner.membership.count({ where: { tenantId: a.tenantId, userId: b.admin.userId } }),
    ).toBe(0);
  });

  it("A's own admin reaches the same ids (they are real objects, not typos); run after the unchanged-state check, as it writes link-issued audit rows", async () => {
    for (const op of withPathIds().filter((o) => o.method === 'GET')) {
      const req = REQUESTS[op.key]!(idsA);
      const res = await call(a.admin, op.method, urlFor(op, req));
      expect(res.status, `${op.key} ${JSON.stringify(res.body)}`).toBe(200);
    }
  });
});

describe('T02: governance routes refuse no session (401) and a role without the grant (403)', () => {
  const governance = new Map(
    governanceRoutes()().map((r) => [
      `${r.method} ${r.path.replace(/^\/api\/v1/, '').replace(/:([A-Za-z]+)/g, '{$1}')}`,
      r,
    ]),
  );
  const ops = () => operations.filter((o) => governance.has(o.key));

  it('every served governance operation is in the contract as implemented', () => {
    expect(ops().length).toBe(governance.size);
  });

  it('401 without a session, on every one', async () => {
    const nobody = { browser: new Browser(server), userId: '' };
    for (const op of ops()) {
      const req = REQUESTS[op.key]!(idsA);
      const res = await call(nobody, op.method, urlFor(op, req), req.body, req.headers);
      expect([res.status, res.body?.error?.code], op.key).toEqual([401, 'unauthenticated']);
    }
  });

  it('403 for a member of A whose role does not grant the action', async () => {
    const roles = ['AUDITOR', 'CONSULTANT', 'DEPARTMENT_OWNER'] as const;
    const members = {
      AUDITOR: await a.as('AUDITOR'),
      CONSULTANT: await a.as('CONSULTANT'),
      DEPARTMENT_OWNER: await a.as('DEPARTMENT_OWNER'),
    };
    for (const op of ops()) {
      const route = governance.get(op.key)!;
      const { action, module } = (route as { permission: { action: Action; module: ModuleKey } })
        .permission;
      // Where every role may do this, an auditor with no engagement is still refused (out of scope).
      const lacking = roles.find((r) => !ROLE_GRANTS[r][module]?.includes(action));
      const req = REQUESTS[op.key]!(idsA);
      const res = await call(
        members[lacking ?? 'AUDITOR'],
        op.method,
        urlFor(op, req),
        req.body,
        req.headers,
      );
      expect([res.status, res.body?.error?.code], `${op.key} as ${lacking ?? 'AUDITOR'}`).toEqual([
        403,
        lacking ? 'role_not_permitted' : 'out_of_scope',
      ]);
    }
  });
});

describe('T02: a changed role or a revoked membership takes effect on the next request', () => {
  it('a PRIVACY_OFFICER demoted to AUDITOR loses member access at once, in the same session', async () => {
    const officer = await a.as('PRIVACY_OFFICER');
    expect((await call(officer, 'GET', '/api/v1/tenant/members')).status).toBe(200);
    await owner.membership.updateMany({
      where: { tenantId: a.tenantId, userId: officer.userId },
      data: { role: 'AUDITOR' },
    });
    const after = await call(officer, 'GET', '/api/v1/tenant/members');
    expect([after.status, after.body.error.code]).toEqual([403, 'role_not_permitted']);
  });

  it('a CLIENT_ADMIN demoted to CONSULTANT can no longer invite or revoke, in the same session', async () => {
    const second = await a.as('CLIENT_ADMIN');
    const invite = () =>
      call(second, 'POST', '/api/v1/users/invite', {
        email: `gate-demote-${randomUUID().slice(0, 8)}@example.test`,
        role: 'AUDITOR',
      });
    expect((await invite()).status).toBe(201);
    await owner.membership.updateMany({
      where: { tenantId: a.tenantId, userId: second.userId },
      data: { role: 'CONSULTANT' },
    });
    const refused = await invite();
    expect([refused.status, refused.body.error.code]).toEqual([403, 'role_not_permitted']);
  });

  it('a member revoked by the admin through the API loses every workspace route at once', async () => {
    const member = await a.as('PRIVACY_OFFICER');
    expect((await call(member, 'GET', '/api/v1/assessments')).status).toBe(200);
    const m = await owner.membership.findFirstOrThrow({
      where: { tenantId: a.tenantId, userId: member.userId },
    });
    const revoke = await call(a.admin, 'POST', `/api/v1/tenant/members/${m.id}/revoke`, {});
    expect(revoke.status).toBe(200);
    for (const op of operations.filter((o) => routeAuth(o) === 'tenant' && o.method === 'GET')) {
      const req = REQUESTS[op.key]!(idsA);
      const res = await call(member, 'GET', urlFor(op, req));
      expect([res.status, res.body?.error?.code], op.key).toEqual([403, 'no_active_membership']);
    }
  });
});
