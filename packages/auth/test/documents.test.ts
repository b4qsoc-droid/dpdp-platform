/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are dynamic JSON checked field by field */
/**
 * M28 documents and templates, M35 tenant languages: HTTP routes against real Better Auth, Postgres (RLS,
 * triggers) and Redis; in-memory object storage. Templates are SYNTHETIC ("TEST-TEMPLATE-1"): the
 * platform never writes policy or template text, and none of the strings below is, or imitates, one.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { seedPlatformStaff, type OwnerClient } from '@dpdp/database/test-support';
import { createMemoryStorage, type MemoryStorage } from '@dpdp/storage';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { loadAuthEnv } from '../src/env.js';
import { createAuthServer, type AuthServer } from '../src/server.js';
import { ownerClient } from './support/helpers.js';
import {
  call,
  code,
  harness,
  seedAssessment,
  type Actor,
  type Res,
  type Workspace,
} from './support/tenants.js';

let server: AuthServer;
let owner: OwnerClient;
let storage: MemoryStorage;
let planId: string;
let grc: Actor; // SUPER_ADMIN staff member who imports and approves templates
let operator: Actor; // OPERATOR staff member: may read the library, never change it
const now = new Date('2026-12-18T10:00:00.000Z');
const h = harness(
  () => server,
  () => owner,
);

const sha256 = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex');
const tag = () => randomBytes(3).toString('hex');

/** A synthetic template body that uses every supported placeholder. */
const SYNTHETIC_BODY = [
  '# TEST-TEMPLATE heading',
  '',
  'Synthetic text for {{organisation_name}}. Owner: {{responsible_owner}}.',
  '',
  '| Field | Value |',
  '| --- | --- |',
  '| Version | {{version}} |',
  '| Approved | {{approval_date}} |',
  '| Effective | {{effective_date}} |',
  '| Review | {{review_date}} |',
  '',
  '## TEST section',
  '',
  'Scope: {{scope}}',
  '',
  'References: {{references}}',
  '',
].join('\n');

beforeAll(async () => {
  owner = ownerClient();
  storage = createMemoryStorage({ now: () => now });
  const env = loadAuthEnv({ ...process.env, NODE_ENV: 'test', REDIS_URL: inject('redisUrl') });
  server = createAuthServer({ env, storage, now: () => now });
  planId = (await h.plan(h.allModules())).id;
  grc = await h.person('staff-grc', true);
  await seedPlatformStaff(owner, grc.userId, 'SUPER_ADMIN');
  operator = await h.person('staff-operator', true);
  await seedPlatformStaff(owner, operator.userId, 'OPERATOR');
});
afterAll(async () => {
  await server.close();
  await owner.$disconnect();
});

async function importTemplate(overrides: Record<string, unknown> = {}): Promise<Res<any>> {
  return call(grc, 'POST', '/api/v1/admin/templates', {
    code: `TEST-TEMPLATE-1-${tag()}`,
    title: 'TEST-TEMPLATE-1',
    category: 'TEST_CATEGORY',
    description: 'Synthetic template for tests.',
    body: SYNTHETIC_BODY,
    ...overrides,
  });
}

/** Imports and approves a synthetic template; returns ids. */
async function approvedTemplate(overrides: Record<string, unknown> = {}) {
  const imported = await importTemplate(overrides);
  expect(imported.status, JSON.stringify(imported.body)).toBe(201);
  const approved = await call(
    grc,
    'POST',
    `/api/v1/admin/templates/versions/${imported.body.version.id}/approve`,
    { confirm_grc_approval: true },
  );
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  return { templateId: imported.body.template.id as string, versionId: imported.body.version.id };
}

async function generate(actor: Actor, templateId: string, extra: Record<string, unknown> = {}) {
  const r = await call(actor, 'POST', '/api/v1/documents', {
    template_id: templateId,
    responsible_owner: 'TEST owner role',
    scope: 'TEST scope text',
    references: 'TEST-REF-1',
    effective_at: '2027-01-01T00:00:00.000Z',
    review_due_at: '2027-12-01T00:00:00.000Z',
    ...extra,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
}

const docPath = (id: string, rest = '') => `/api/v1/documents/${id}${rest}`;

describe('template library (platform staff)', () => {
  it('imports a DRAFT version, lists placeholders, and only SUPER_ADMIN may import', async () => {
    const r = await importTemplate();
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.version).toMatchObject({
      version: 1,
      status: 'DRAFT',
      content_hash: sha256(SYNTHETIC_BODY),
      approved_at: null,
    });
    expect(r.body.version.placeholders).toEqual([
      'organisation_name',
      'responsible_owner',
      'version',
      'approval_date',
      'effective_date',
      'review_date',
      'scope',
      'references',
    ]);
    const again = await importTemplate({ code: r.body.template.code });
    expect(again.body.version.version).toBe(2);

    expect((await call(operator, 'GET', '/api/v1/admin/templates')).status).toBe(200);
    const refused = await call(operator, 'POST', '/api/v1/admin/templates', {
      code: `TEST-TEMPLATE-1-${tag()}`,
      title: 'TEST-TEMPLATE-1',
      category: 'TEST_CATEGORY',
      body: SYNTHETIC_BODY,
    });
    expect(refused.status).toBe(403);
    const audit = await owner.platformAuditEvent.findFirstOrThrow({
      where: { action: 'template.imported', targetId: r.body.version.id },
    });
    expect(audit.metadata).toMatchObject({ version: 1, placeholderCount: 8 });
  });

  it('refuses unknown or malformed placeholders as a whole (422) and stores nothing', async () => {
    const codeValue = `TEST-TEMPLATE-1-${tag()}`;
    const r = await importTemplate({
      code: codeValue,
      body: 'Synthetic {{not_a_placeholder}} and {{ broken',
    });
    expect(r.status).toBe(422);
    expect(code(r)).toBe('invalid_template');
    expect(r.body.issues.length).toBeGreaterThanOrEqual(2);
    expect(await owner.template.count({ where: { code: codeValue } })).toBe(0);
  });

  it('approval needs confirm_grc_approval; an approved version is immutable, even for the owner role', async () => {
    const r = await importTemplate();
    const id = r.body.version.id;
    const path = `/api/v1/admin/templates/versions/${id}/approve`;
    expect((await call(grc, 'POST', path, {})).status).toBe(400);
    expect((await call(grc, 'POST', path, { confirm_grc_approval: false })).status).toBe(400);
    const ok = await call(grc, 'POST', path, { confirm_grc_approval: true });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ status: 'APPROVED', approved_by_id: grc.userId });
    expect((await call(grc, 'POST', path, { confirm_grc_approval: true })).status).toBe(409);
    expect((await call(grc, 'DELETE', `/api/v1/admin/templates/versions/${id}`)).status).toBe(409);

    // The trigger refuses any change to an approved version's content, below the API.
    await expect(
      owner.$executeRawUnsafe(
        `UPDATE template_versions SET content = '{"format":"markdown","body":"changed"}'::jsonb WHERE id = $1::uuid`,
        id,
      ),
    ).rejects.toThrow();
    await expect(
      owner.$executeRawUnsafe(`DELETE FROM template_versions WHERE id = $1::uuid`, id),
    ).rejects.toThrow();
    const row = await owner.templateVersion.findUniqueOrThrow({ where: { id } });
    expect(row.contentHash).toBe(sha256(SYNTHETIC_BODY));

    // Retiring is the one allowed change: no new documents from it.
    const retired = await call(grc, 'POST', `/api/v1/admin/templates/versions/${id}/retire`);
    expect(retired.body.status).toBe('RETIRED');
  });

  it('maps a template to control definition codes and reports the unknown ones', async () => {
    const r = await importTemplate();
    const res = await call(grc, 'PUT', `/api/v1/admin/templates/${r.body.template.id}/controls`, {
      control_codes: ['TEST-CTL-1', 'TEST-NOT-A-CONTROL-ZZ'],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.template.control_codes).toEqual(['TEST-CTL-1', 'TEST-NOT-A-CONTROL-ZZ']);
    expect(res.body.unknown_codes).toContain('TEST-NOT-A-CONTROL-ZZ');
  });

  it('tenant users cannot reach the library', async () => {
    const ws = await h.workspace(planId);
    expect((await call(ws.admin, 'GET', '/api/v1/admin/templates')).status).toBe(403);
  });
});

describe('generating a document from an approved template', () => {
  it('lists only approved templates and fills content placeholders; record placeholders wait', async () => {
    const { templateId } = await approvedTemplate();
    const draftOnly = await importTemplate();
    const ws = await h.workspace(planId);
    const list = await call(ws.admin, 'GET', '/api/v1/document-templates');
    const ids = list.body.data.map((t: any) => t.template_id ?? t.id);
    expect(ids).toContain(templateId);
    expect(ids).not.toContain(draftOnly.body.template.id);

    const tenant = await owner.tenant.findUniqueOrThrow({ where: { id: ws.tenantId } });
    const doc = await generate(ws.admin, templateId);
    expect(doc).toMatchObject({ status: 'DRAFT', source: 'TEMPLATE', current_version_no: 1 });
    const body: string = doc.draft.body;
    expect(body).toContain(`Synthetic text for ${tenant.name}.`);
    expect(body).toContain('Owner: TEST owner role.');
    expect(body).toContain('Scope: TEST scope text');
    expect(body).toContain('References: TEST-REF-1');
    expect(body).toContain('{{version}}');
    expect(body).toContain('{{approval_date}}');
    expect(doc.draft.unfilled_placeholders).toEqual([]);
    expect(doc.draft.record_placeholders).toEqual(
      expect.arrayContaining(['version', 'approval_date', 'effective_date', 'review_date']),
    );
    // A tenant profile's legal name wins over the workspace name.
    await owner.tenantProfile.create({
      data: { tenantId: ws.tenantId, legalName: 'TEST Legal Name Pvt Ltd' },
    });
    const withProfile = await generate(ws.admin, templateId);
    expect(withProfile.draft.body).toContain('Synthetic text for TEST Legal Name Pvt Ltd.');
  });

  it('an unfilled content placeholder blocks submission until it is edited in', async () => {
    const { templateId } = await approvedTemplate();
    const ws = await h.workspace(planId);
    const doc = await generate(ws.admin, templateId, { references: undefined });
    expect(doc.draft.unfilled_placeholders).toEqual(['references']);
    const submit = await call(ws.admin, 'POST', docPath(doc.id, '/submit'));
    expect(submit.status).toBe(409);
    expect(code(submit)).toBe('unfilled_placeholders');
    const edited = await call(ws.admin, 'PUT', docPath(doc.id, '/draft'), {
      body: doc.draft.body.replace('{{references}}', 'TEST-REF-2'),
    });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(edited.body.draft.unfilled_placeholders).toEqual([]);
    expect((await call(ws.admin, 'POST', docPath(doc.id, '/submit'))).status).toBe(200);
  });

  it('a retired template cannot start a new document', async () => {
    const { templateId, versionId } = await approvedTemplate();
    await call(grc, 'POST', `/api/v1/admin/templates/versions/${versionId}/retire`);
    const ws = await h.workspace(planId);
    const r = await call(ws.admin, 'POST', '/api/v1/documents', { template_id: templateId });
    expect(r.status).toBe(404);
  });
});

describe('approval rules', () => {
  it('with two approvers, the submitter cannot approve; the other one can', async () => {
    const { templateId } = await approvedTemplate();
    const ws = await h.workspace(planId);
    const po = await ws.as('PRIVACY_OFFICER');
    const doc = await generate(ws.admin, templateId);
    expect((await call(ws.admin, 'POST', docPath(doc.id, '/submit'))).status).toBe(200);

    const self = await call(ws.admin, 'POST', docPath(doc.id, '/approve'), {
      confirm_self_approval: true,
    });
    expect(self.status).toBe(409);
    expect(code(self)).toBe('approver_must_differ');

    const ok = await call(po, 'POST', docPath(doc.id, '/approve'), {});
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.status).toBe('APPROVED');
    const v1 = ok.body.versions[0];
    expect(v1).toMatchObject({
      version: 1,
      state: 'APPROVED',
      submitted_by_id: ws.admin.userId,
      approved_by_id: po.userId,
      self_approved: false,
    });
    // The record placeholders are frozen into the approved text and the hash is of that text.
    const row = await owner.documentVersion.findFirstOrThrow({ where: { id: v1.id } });
    const approvedBody = (row.content as any).body as string;
    expect(approvedBody).toContain('| Version | 1 |');
    expect(approvedBody).toContain('| Approved | 2026-12-18 |');
    expect(approvedBody).toContain('| Effective | 2027-01-01 |');
    expect(approvedBody).toContain('| Review | 2027-12-01 |');
    expect(approvedBody).not.toMatch(/\{\{/);
    expect(v1.content_hash).toBe(sha256(approvedBody));

    // Approved versions are immutable below the API too.
    await expect(
      owner.$executeRawUnsafe(
        `UPDATE document_versions SET change_note = 'changed' WHERE id = $1::uuid`,
        v1.id,
      ),
    ).rejects.toThrow();

    const published = await call(po, 'POST', docPath(doc.id, '/publish'));
    expect(published.body).toMatchObject({ status: 'PUBLISHED', published_version_no: 1 });
  });

  it('a one-approver workspace records self-approval explicitly', async () => {
    const { templateId } = await approvedTemplate();
    const ws = await h.workspace(planId);
    await ws.as('CONSULTANT'); // not an approver: still one approver
    const doc = await generate(ws.admin, templateId);
    await call(ws.admin, 'POST', docPath(doc.id, '/submit'));
    const unconfirmed = await call(ws.admin, 'POST', docPath(doc.id, '/approve'), {});
    expect(unconfirmed.status).toBe(409);
    expect(code(unconfirmed)).toBe('self_approval_unconfirmed');
    const ok = await call(ws.admin, 'POST', docPath(doc.id, '/approve'), {
      confirm_self_approval: true,
    });
    expect(ok.status).toBe(200);
    expect(ok.body.versions[0]).toMatchObject({
      self_approved: true,
      approved_by_id: ws.admin.userId,
    });
    expect(ok.body.approver_count).toBe(1);
    const audit = await owner.auditEvent.findFirstOrThrow({
      where: { tenantId: ws.tenantId, action: 'document.approved', targetId: doc.id },
    });
    expect(audit.metadata).toEqual({ version: 1, selfApproved: true });
  });

  it('a consultant may draft and submit but not approve, return or publish', async () => {
    const { templateId } = await approvedTemplate();
    const ws = await h.workspace(planId);
    const consultant = await ws.as('CONSULTANT');
    const doc = await generate(consultant, templateId);
    expect((await call(consultant, 'POST', docPath(doc.id, '/submit'))).status).toBe(200);
    expect((await call(consultant, 'POST', docPath(doc.id, '/approve'), {})).status).toBe(403);
    expect(
      (await call(consultant, 'POST', docPath(doc.id, '/return'), { note: 'TEST note' })).status,
    ).toBe(403);
    // The admin returns it with a note; it is a draft again.
    const returned = await call(ws.admin, 'POST', docPath(doc.id, '/return'), {
      note: 'TEST note',
    });
    expect(returned.body.status).toBe('DRAFT');
    expect(returned.body.versions[0].review_note).toBe('TEST note');
  });

  it('a new version starts from the approved text; history keeps both', async () => {
    const { templateId } = await approvedTemplate();
    const ws = await h.workspace(planId);
    const po = await ws.as('PRIVACY_OFFICER');
    const doc = await generate(ws.admin, templateId);
    await call(ws.admin, 'POST', docPath(doc.id, '/submit'));
    await call(po, 'POST', docPath(doc.id, '/approve'), {});
    await call(po, 'POST', docPath(doc.id, '/publish'));
    const v2 = await call(ws.admin, 'POST', docPath(doc.id, '/versions'), {
      change_note: 'TEST change',
    });
    expect(v2.status, JSON.stringify(v2.body)).toBe(201);
    expect(v2.body.document.versions.map((v: any) => v.version)).toEqual([2, 1]);
    expect(v2.body.document.draft.body).toContain('{{version}}');
    const again = await call(ws.admin, 'POST', docPath(doc.id, '/versions'), {});
    expect(code(again)).toBe('draft_open');
  });
});

describe('control links', () => {
  it('linking controls never changes their status, writes no status event and creates no evidence', async () => {
    const { templateId } = await approvedTemplate();
    const ws = await h.workspace(planId);
    const seeded = await seedAssessment(owner, ws.tenantId, ws.admin.userId, ['GAP', 'PARTIAL']);
    const before = await owner.control.findMany({
      where: { id: { in: seeded.controls } },
      select: { id: true, status: true, updatedAt: true },
      orderBy: { id: 'asc' },
    });
    const events = () => owner.controlStatusEvent.count({ where: { tenantId: ws.tenantId } });
    const eventsBefore = await events();
    const doc = await generate(ws.admin, templateId);
    const r = await call(ws.admin, 'PUT', docPath(doc.id, '/controls'), {
      control_ids: seeded.controls,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.controls.map((c: any) => c.status).sort()).toEqual(['GAP', 'PARTIAL']);

    // Even approving and publishing the linked document does not touch them.
    const po = await ws.as('PRIVACY_OFFICER');
    await call(ws.admin, 'POST', docPath(doc.id, '/submit'));
    await call(po, 'POST', docPath(doc.id, '/approve'), {});
    await call(po, 'POST', docPath(doc.id, '/publish'));

    const after = await owner.control.findMany({
      where: { id: { in: seeded.controls } },
      select: { id: true, status: true, updatedAt: true },
      orderBy: { id: 'asc' },
    });
    expect(after).toEqual(before);
    expect(await events()).toBe(eventsBefore);
    expect(await owner.evidence.count({ where: { tenantId: ws.tenantId } })).toBe(0);
    expect(
      await owner.outboxEvent.count({
        where: { tenantId: ws.tenantId, eventType: { startsWith: 'control.' } },
      }),
    ).toBe(0);
    const audit = await owner.auditEvent.findFirstOrThrow({
      where: { tenantId: ws.tenantId, action: 'document.controls_linked' },
    });
    expect(audit.metadata).toEqual({ added: 2, removed: 0, total: 2 });
  });

  it('a control of another workspace cannot be linked (refused as unknown; nothing linked)', async () => {
    const { templateId } = await approvedTemplate();
    const ws = await h.workspace(planId);
    const other = await h.workspace(planId);
    const theirs = await seedAssessment(owner, other.tenantId, other.admin.userId, ['GAP']);
    const doc = await generate(ws.admin, templateId);
    const r = await call(ws.admin, 'PUT', docPath(doc.id, '/controls'), {
      control_ids: theirs.controls,
    });
    expect(r.status).toBe(400);
    expect(code(r)).toBe('invalid_control');
    expect(await owner.documentControl.count({ where: { documentId: doc.id } })).toBe(0);
  });
});

describe('uploading an existing document', () => {
  const PDF = new TextEncoder().encode('%PDF-1.7\n% synthetic test file\n%%EOF\n');

  async function startUpload(ws: Workspace, file: Uint8Array, contentType = 'application/pdf') {
    const r = await call(ws.admin, 'POST', '/api/v1/documents/uploads', {
      title: 'TEST uploaded document',
      document_type: 'TEST_TYPE',
      file: { file_name: 'test-file.pdf', content_type: contentType, size_bytes: file.byteLength },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const version = await owner.documentVersion.findFirstOrThrow({
      where: { documentId: r.body.document.id, version: 1 },
      include: { fileObject: true },
    });
    const ref = { bucket: version.fileObject!.bucket, key: version.fileObject!.objectKey };
    return {
      doc: r.body.document,
      upload: r.body.upload,
      ref,
      fileObjectId: version.fileObject!.id,
    };
  }

  it('goes to quarantine, waits for the malware scan, and is approvable only once CLEAN', async () => {
    const ws = await h.workspace(planId);
    const { doc, upload, ref, fileObjectId } = await startUpload(ws, PDF);
    expect(upload.url).toBeTruthy();
    expect(ref.bucket).toBe(storage.buckets.quarantine);
    expect(ref.key.startsWith(`t/${ws.tenantId}/documents/`)).toBe(true);

    const early = await call(ws.admin, 'POST', docPath(doc.id, '/versions/1/upload-complete'));
    expect(code(early)).toBe('file_not_uploaded');

    storage.seed(ref, PDF);
    const done = await call(ws.admin, 'POST', docPath(doc.id, '/versions/1/upload-complete'));
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toMatchObject({ kind: 'FILE', content_hash: sha256(PDF) });
    const file = await owner.fileObject.findUniqueOrThrow({ where: { id: fileObjectId } });
    expect(file).toMatchObject({ scanStatus: 'PENDING', purpose: 'DOCUMENT', sha256: sha256(PDF) });

    expect((await call(ws.admin, 'POST', docPath(doc.id, '/submit'))).status).toBe(200);
    const blocked = await call(ws.admin, 'POST', docPath(doc.id, '/approve'), {
      confirm_self_approval: true,
    });
    expect(code(blocked)).toBe('file_not_scanned');
    expect(code(await call(ws.admin, 'GET', docPath(doc.id, '/versions/1/file')))).toBe(
      'file_not_scanned',
    );

    // The scanner's verdict (the worker's files sweep is tested in apps/worker).
    await owner.fileObject.update({
      where: { id: fileObjectId },
      data: { scanStatus: 'CLEAN', scannedAt: now },
    });
    const ok = await call(ws.admin, 'POST', docPath(doc.id, '/approve'), {
      confirm_self_approval: true,
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const link = await call(ws.admin, 'GET', docPath(doc.id, '/versions/1/file'));
    expect(link.status).toBe(200);
    expect(link.body.file_name).toBe('test-file.pdf');
  });

  it('bytes that do not match the declared type are deleted (422)', async () => {
    const ws = await h.workspace(planId);
    const text = new TextEncoder().encode('synthetic text, not a pdf\n');
    const { doc, ref } = await startUpload(ws, text);
    storage.seed(ref, text);
    const r = await call(ws.admin, 'POST', docPath(doc.id, '/versions/1/upload-complete'));
    expect(r.status).toBe(422);
    expect(code(r)).toBe('file_type_mismatch');
    expect(storage.read(ref)).toBeNull();
  });

  it('an infected verdict blocks approval for good', async () => {
    const ws = await h.workspace(planId);
    const { doc, ref, fileObjectId } = await startUpload(ws, PDF);
    storage.seed(ref, PDF);
    await call(ws.admin, 'POST', docPath(doc.id, '/versions/1/upload-complete'));
    await owner.fileObject.update({
      where: { id: fileObjectId },
      data: { scanStatus: 'INFECTED', scannedAt: now },
    });
    await call(ws.admin, 'POST', docPath(doc.id, '/submit'));
    const r = await call(ws.admin, 'POST', docPath(doc.id, '/approve'), {
      confirm_self_approval: true,
    });
    expect(r.status).toBe(409);
  });
});

describe('isolation and scoping', () => {
  it("another workspace's document is 404 on every route", async () => {
    const { templateId } = await approvedTemplate();
    const ws = await h.workspace(planId);
    const other = await h.workspace(planId);
    const doc = await generate(ws.admin, templateId);
    const id = doc.id;
    const attempts: [string, string, unknown?][] = [
      ['GET', docPath(id)],
      ['PATCH', docPath(id), { title: 'TEST' }],
      ['PUT', docPath(id, '/draft'), { body: 'TEST' }],
      ['POST', docPath(id, '/submit')],
      ['POST', docPath(id, '/approve'), {}],
      ['POST', docPath(id, '/publish')],
      ['POST', docPath(id, '/archive')],
      ['PUT', docPath(id, '/controls'), { control_ids: [] }],
      ['POST', docPath(id, '/exports'), { format: 'PDF' }],
      ['POST', docPath(id, '/versions'), {}],
      ['GET', docPath(id, '/versions/1/file')],
    ];
    for (const [method, path, body] of attempts) {
      const r = await call(other.admin, method, path, body);
      expect(r.status, `${method} ${path}`).toBe(404);
    }
    const list = await call(other.admin, 'GET', '/api/v1/documents');
    expect(list.body.data.map((d: any) => d.id)).not.toContain(id);
    // Nothing changed.
    const row = await owner.document.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe('DRAFT');
  });

  it('a department owner sees and edits only the documents they own', async () => {
    const { templateId } = await approvedTemplate();
    const ws = await h.workspace(planId);
    const dept = await ws.as('DEPARTMENT_OWNER');
    const adminDoc = await generate(ws.admin, templateId);
    const mine = await generate(dept, templateId, { owner_user_id: ws.admin.userId });
    // A department owner always owns what they create.
    expect(mine.owner_user_id).toBe(dept.userId);
    const list = await call(dept, 'GET', '/api/v1/documents');
    expect(list.body.data.map((d: any) => d.id)).toEqual([mine.id]);
    expect((await call(dept, 'GET', docPath(adminDoc.id))).status).toBe(404);
    expect((await call(dept, 'PUT', docPath(adminDoc.id, '/draft'), { body: 'x' })).status).toBe(
      404,
    );
  });

  it('an auditor reads but cannot change', async () => {
    const { templateId } = await approvedTemplate();
    const ws = await h.workspace(planId);
    const auditor = await ws.as('AUDITOR', { auditScope: randomUUID() });
    const doc = await generate(ws.admin, templateId);
    expect((await call(auditor, 'GET', docPath(doc.id))).status).toBe(200);
    expect((await call(auditor, 'PUT', docPath(doc.id, '/draft'), { body: 'x' })).status).toBe(403);
  });
});

describe('exports', () => {
  it('needs an approved version, then queues a report job with report.requested', async () => {
    const { templateId } = await approvedTemplate();
    const ws = await h.workspace(planId);
    const doc = await generate(ws.admin, templateId);
    const early = await call(ws.admin, 'POST', docPath(doc.id, '/exports'), { format: 'PDF' });
    expect(early.status).toBe(409);
    expect(code(early)).toBe('no_approved_version');

    await call(ws.admin, 'POST', docPath(doc.id, '/submit'));
    await call(ws.admin, 'POST', docPath(doc.id, '/approve'), { confirm_self_approval: true });
    for (const format of ['PDF', 'MARKDOWN'] as const) {
      const r = await call(ws.admin, 'POST', docPath(doc.id, '/exports'), { format });
      expect(r.status, JSON.stringify(r.body)).toBe(202);
      expect(r.body).toMatchObject({ format, status: 'QUEUED', version: 1 });
      const event = await owner.outboxEvent.findFirstOrThrow({
        where: {
          tenantId: ws.tenantId,
          eventType: 'report.requested',
          payload: { path: ['data', 'report_id'], equals: r.body.id },
        },
      });
      expect((event.payload as any).data).toMatchObject({
        report_type: format === 'PDF' ? 'DOCUMENT_PDF' : 'DOCUMENT_MARKDOWN',
        format,
      });
      const status = await call(ws.admin, 'GET', docPath(doc.id, `/exports/${r.body.id}`));
      expect(status.body).toMatchObject({ status: 'QUEUED', download: null });
    }
    const detail = await call(ws.admin, 'GET', docPath(doc.id));
    expect(detail.body.exports).toHaveLength(2);
  });
});

describe('tenant languages (M35)', () => {
  it('lists every platform language; only English is approved and enabled by default', async () => {
    const ws = await h.workspace(planId);
    const r = await call(ws.admin, 'GET', '/api/v1/tenant/languages');
    expect(r.status).toBe(200);
    expect(r.body.default_locale).toBe('en-IN');
    const en = r.body.data.find((l: any) => l.locale === 'en-IN');
    expect(en).toMatchObject({ platform_status: 'APPROVED', enabled: true, is_default: true });
    const others = r.body.data.filter((l: any) => l.locale !== 'en-IN');
    expect(others).toHaveLength(22);
    for (const l of others) {
      expect(l).toMatchObject({
        platform_status: 'NOT_YET_AVAILABLE',
        enabled: false,
        eighth_schedule: true,
      });
    }
  });

  it('refuses a language the platform has not approved, and the default cannot be disabled', async () => {
    const ws = await h.workspace(planId);
    const hi = await call(ws.admin, 'PUT', '/api/v1/tenant/languages/hi-IN');
    expect(hi.status).toBe(409);
    expect(code(hi)).toBe('language_not_available');
    expect((await call(ws.admin, 'PUT', '/api/v1/tenant/languages/xx-ZZ')).status).toBe(404);
    const def = await call(ws.admin, 'DELETE', '/api/v1/tenant/languages/en-IN');
    expect(code(def)).toBe('default_language');
    const en = await call(ws.admin, 'PUT', '/api/v1/tenant/languages/en-IN');
    expect(en.status).toBe(200);
    expect(await owner.tenantLanguage.count({ where: { tenantId: ws.tenantId } })).toBe(1);
    expect(
      await owner.auditEvent.count({
        where: { tenantId: ws.tenantId, action: 'tenant_language.enabled' },
      }),
    ).toBe(1);
    const po = await ws.as('PRIVACY_OFFICER');
    expect((await call(po, 'GET', '/api/v1/tenant/languages')).status).toBe(200);
    expect((await call(po, 'PUT', '/api/v1/tenant/languages/en-IN')).status).toBe(403);
  });
});
