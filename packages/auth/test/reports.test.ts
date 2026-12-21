/**
 * M34 report API: request, status, signed download URL. Real Better Auth, Postgres (RLS, triggers) and
 * Redis; in-memory object storage. Generation itself is the worker's job and is tested in apps/worker.
 */
import { randomUUID } from 'node:crypto';
import { createMemoryStorage, type MemoryStorage } from '@dpdp/storage';
import type { OwnerClient } from '@dpdp/database/test-support';
import type { Schemas } from '@dpdp/shared-types';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { loadAuthEnv } from '../src/env.js';
import { createAuthServer, type AuthServer } from '../src/server.js';
import { Browser, ownerClient } from './support/helpers.js';
import { call, code, harness, seedAssessment, type Workspace } from './support/tenants.js';

let server: AuthServer;
let owner: OwnerClient;
let storage: MemoryStorage;
let withReports: string;
let withoutReports: string;
const now = new Date('2026-12-18T10:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const h = harness(
  () => server,
  () => owner,
);

beforeAll(async () => {
  owner = ownerClient();
  storage = createMemoryStorage({ now: () => now });
  const env = loadAuthEnv({ ...process.env, NODE_ENV: 'test', REDIS_URL: inject('redisUrl') });
  server = createAuthServer({ env, storage, now: () => now });
  withReports = (await h.plan(h.allModules())).id;
  withoutReports = (await h.plan(h.allModules().filter((m) => m !== 'module.reports'))).id;
});
afterAll(async () => {
  await server.close();
  await owner.$disconnect();
});

const range = { from: '2026-12-01T00:00:00.000Z', to: '2026-12-10T00:00:00.000Z' };
const request = (ws: Workspace['admin'], body: unknown) =>
  call<Schemas['Report']>(ws, 'POST', '/api/v1/reports', body);

describe('requesting a report', () => {
  it('records a QUEUED job, an audit row and a report.requested outbox event, and returns 202', async () => {
    const ws = await h.workspace(withReports);
    const r = await request(ws.admin, { type: 'TASKS' });
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    expect(r.body).toMatchObject({
      type: 'TASKS',
      format: 'CSV',
      status: 'QUEUED',
      requested_by_id: ws.admin.userId,
      sha256: null,
      generated_at: null,
    });
    const event = await owner.outboxEvent.findFirstOrThrow({
      where: { tenantId: ws.tenantId, eventType: 'report.requested' },
    });
    expect(event.payload).toMatchObject({
      data: { report_id: r.body.id, report_type: 'TASKS', format: 'CSV' },
    });
    const audit = await owner.auditEvent.findFirstOrThrow({
      where: { tenantId: ws.tenantId, action: 'report.requested', targetId: r.body.id },
    });
    expect(audit.metadata).toEqual({ reportType: 'TASK_REGISTER', format: 'CSV' });
    const row = await owner.reportSnapshot.findUniqueOrThrow({ where: { id: r.body.id } });
    expect(row).toMatchObject({
      reportType: 'TASK_REGISTER',
      status: 'QUEUED',
      tenantId: ws.tenantId,
    });
  });

  it('readiness is a PDF; the controls register and the audit trail are CSV', async () => {
    const ws = await h.workspace(withReports);
    expect((await request(ws.admin, { type: 'READINESS' })).body).toMatchObject({ format: 'PDF' });
    expect((await request(ws.admin, { type: 'CONTROLS_REGISTER' })).body).toMatchObject({
      format: 'CSV',
    });
    expect((await request(ws.admin, { type: 'AUDIT_TRAIL', ...range })).body).toMatchObject({
      format: 'CSV',
      from: range.from,
      to: range.to,
    });
  });

  it('validates the body and the date range', async () => {
    const ws = await h.workspace(withReports);
    const bad = async (body: unknown, status: number, errorCode?: string) => {
      const r = await request(ws.admin, body);
      expect(r.status, JSON.stringify(body)).toBe(status);
      if (errorCode) expect(code(r), JSON.stringify(body)).toBe(errorCode);
    };
    await bad({ type: 'NOPE' }, 400);
    await bad({}, 400);
    await bad({ type: 'TASKS', extra: 1 }, 400);
    await bad({ type: 'AUDIT_TRAIL' }, 400, 'date_range_required');
    await bad({ type: 'AUDIT_TRAIL', from: range.from }, 400, 'date_range_required');
    await bad({ type: 'AUDIT_TRAIL', from: range.to, to: range.from }, 400, 'invalid_date_range');
    await bad(
      { type: 'AUDIT_TRAIL', from: '2025-01-01T00:00:00Z', to: '2026-12-10T00:00:00Z' },
      400,
      'date_range_too_long',
    );
    await bad(
      { type: 'AUDIT_TRAIL', from: '2026-12-01T00:00:00Z', to: '2027-02-01T00:00:00Z' },
      400,
      'invalid_date_range',
    );
    await bad({ type: 'TASKS', ...range }, 400, 'unexpected_date_range');
    await bad(
      { type: 'AUDIT_TRAIL', ...range, assessment_id: randomUUID() },
      400,
      'unexpected_assessment',
    );
    await bad({ type: 'READINESS', assessment_id: randomUUID() }, 404);
    expect(await owner.reportSnapshot.count({ where: { tenantId: ws.tenantId } })).toBe(0);
  });

  it('at most 5 reports wait or run at once per workspace', async () => {
    const ws = await h.workspace(withReports);
    for (let i = 0; i < 5; i += 1)
      expect((await request(ws.admin, { type: 'TASKS' })).status).toBe(202);
    const sixth = await request(ws.admin, { type: 'TASKS' });
    expect(sixth.status).toBe(409);
    expect(code(sixth)).toBe('too_many_reports_in_progress');
    // Another workspace is not affected.
    const other = await h.workspace(withReports);
    expect((await request(other.admin, { type: 'TASKS' })).status).toBe(202);
  });

  it('a readiness report can name an assessment of this workspace, never another', async () => {
    const ws = await h.workspace(withReports);
    const mine = await seedAssessment(owner, ws.tenantId, ws.admin.userId, ['GAP']);
    const ok = await request(ws.admin, { type: 'READINESS', assessment_id: mine.assessmentId });
    expect(ok.status).toBe(202);
    expect(ok.body.assessment_id).toBe(mine.assessmentId);
    const other = await h.workspace(withReports);
    expect(
      (await request(other.admin, { type: 'READINESS', assessment_id: mine.assessmentId })).status,
    ).toBe(404);
  });

  it('without an assessment_id the latest assessment is stored on the report, as requested from the UI', async () => {
    const ws = await h.workspace(withReports);
    // No assessment yet: nothing to pin (the job then fails with no_assessment, as before).
    const none = await request(ws.admin, { type: 'READINESS' });
    expect(none.status).toBe(202);
    expect(none.body.assessment_id).toBeNull();

    const mine = await seedAssessment(owner, ws.tenantId, ws.admin.userId, ['GAP']);
    for (const type of ['READINESS', 'CONTROLS_REGISTER']) {
      const r = await request(ws.admin, { type });
      expect(r.status).toBe(202);
      expect(r.body.assessment_id).toBe(mine.assessmentId);
      const row = await owner.reportSnapshot.findUniqueOrThrow({ where: { id: r.body.id } });
      expect(row.assessmentId).toBe(mine.assessmentId);
    }
    // Reports that are not about an assessment do not name one.
    const tasks = await request(ws.admin, { type: 'TASKS' });
    expect(tasks.body.assessment_id).toBeNull();
  });
});

describe('who may do what', () => {
  it('request: CLIENT_ADMIN, PRIVACY_OFFICER, AUDITOR; not CONSULTANT, not DEPARTMENT_OWNER', async () => {
    const ws = await h.workspace(withReports);
    const auditId = randomUUID();
    const officer = await ws.as('PRIVACY_OFFICER');
    const auditor = await ws.as('AUDITOR', { auditScope: auditId });
    const consultant = await ws.as('CONSULTANT');
    const deptOwner = await ws.as('DEPARTMENT_OWNER');
    for (const a of [ws.admin, officer, auditor]) {
      expect((await request(a, { type: 'TASKS' })).status).toBe(202);
    }
    expect(code(await request(consultant, { type: 'TASKS' }))).toBe('role_not_permitted');
    expect((await request(deptOwner, { type: 'TASKS' })).status).toBe(403);
    expect((await call(deptOwner, 'GET', '/api/v1/reports')).status).toBe(403);
  });

  it('an auditor with no audit engagement has no access to reports at all', async () => {
    const ws = await h.workspace(withReports);
    const stray = await ws.as('AUDITOR');
    expect(code(await request(stray, { type: 'TASKS' }))).toBe('out_of_scope');
  });

  it('the audit trail export is for CLIENT_ADMIN and AUDITOR only: not requestable, listed or readable by others', async () => {
    const ws = await h.workspace(withReports);
    const officer = await ws.as('PRIVACY_OFFICER');
    const consultant = await ws.as('CONSULTANT');
    const auditor = await ws.as('AUDITOR', { auditScope: randomUUID() });

    const denied = await request(officer, { type: 'AUDIT_TRAIL', ...range });
    expect(denied.status).toBe(403);
    expect(code(denied)).toBe('role_not_permitted');

    const byAdmin = await request(ws.admin, { type: 'AUDIT_TRAIL', ...range });
    expect(byAdmin.status).toBe(202);
    const byAuditor = await request(auditor, { type: 'AUDIT_TRAIL', ...range });
    expect(byAuditor.status).toBe(202);

    const listed = (a: Workspace['admin']) =>
      call<Schemas['ReportPage']>(a, 'GET', '/api/v1/reports').then((r) =>
        r.body.data.map((x) => x.id),
      );
    expect(await listed(ws.admin)).toEqual(
      expect.arrayContaining([byAdmin.body.id, byAuditor.body.id]),
    );
    expect(await listed(auditor)).toContain(byAdmin.body.id);
    for (const other of [officer, consultant]) {
      const ids = await listed(other);
      expect(ids).not.toContain(byAdmin.body.id);
      expect(ids).not.toContain(byAuditor.body.id);
      expect((await call(other, 'GET', `/api/v1/reports/${byAdmin.body.id}`)).status).toBe(404);
    }
  });

  it('the module must be in the plan (403 entitlement_required)', async () => {
    const ws = await h.workspace(withoutReports);
    const r = await request(ws.admin, { type: 'TASKS' });
    expect(r.status).toBe(403);
    expect(code(r)).toBe('entitlement_required');
    expect((await call(ws.admin, 'GET', '/api/v1/reports')).status).toBe(403);
  });

  it('is cookie-session only and needs a same-origin request for POST', async () => {
    const ws = await h.workspace(withReports);
    const res = await ws.admin.browser.fetch('/api/v1/reports', {
      method: 'POST',
      body: { type: 'TASKS' },
      origin: 'https://evil.example.test',
    });
    expect(res.status).toBe(403);
  });
});

describe('status and download', () => {
  async function finish(ws: Workspace, id: string, ext: 'csv' | 'pdf' = 'csv') {
    const file = await owner.fileObject.create({
      data: {
        tenantId: ws.tenantId,
        purpose: 'REPORT',
        bucket: storage.buckets.reports,
        objectKey: `t/${ws.tenantId}/reports/${id}.${ext}`,
        sha256: 'b'.repeat(64),
        sizeBytes: 1234n,
        mimeType: ext === 'csv' ? 'text/csv' : 'application/pdf',
        displayName: `tasks-2026-12-18.${ext}`,
      },
    });
    await owner.reportSnapshot.update({
      where: { id },
      data: {
        status: 'SUCCEEDED',
        fileObjectId: file.id,
        sha256: 'b'.repeat(64),
        generatedAt: now,
        rowCount: 7,
        limitations: 'First line.\nSecond line.',
      },
    });
  }

  it('no download until the job succeeded', async () => {
    const ws = await h.workspace(withReports);
    const r = await request(ws.admin, { type: 'TASKS' });
    const got = await call<Schemas['ReportDetail']>(
      ws.admin,
      'GET',
      `/api/v1/reports/${r.body.id}`,
    );
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ status: 'QUEUED', download: null });
    expect(storage.signed).toHaveLength(0);
  });

  it('a generated report returns a short-lived signed URL, and each URL issued is audited', async () => {
    const ws = await h.workspace(withReports);
    const r = await request(ws.admin, { type: 'TASKS' });
    await finish(ws, r.body.id);
    const before = storage.signed.length;
    const got = await call<Schemas['ReportDetail']>(
      ws.admin,
      'GET',
      `/api/v1/reports/${r.body.id}`,
    );
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({
      status: 'SUCCEEDED',
      sha256: 'b'.repeat(64),
      row_count: 7,
      size_bytes: 1234,
      file_name: 'tasks-2026-12-18.csv',
      limitations: ['First line.', 'Second line.'],
    });
    const download = got.body.download!;
    expect(download.url).toContain(`mem-reports/t/${ws.tenantId}/reports/${r.body.id}.csv`);
    expect(download.file_name).toBe('tasks-2026-12-18.csv');
    // Valid for the storage TTL (300 s here), counted from now.
    expect(new Date(download.expires_at).getTime()).toBe(now.getTime() + 300_000);
    expect(storage.signed).toHaveLength(before + 1);
    expect(storage.signed.at(-1)!.fileName).toBe('tasks-2026-12-18.csv');
    expect(DAY).toBeGreaterThan(300_000);
    const audits = await owner.auditEvent.findMany({
      where: { tenantId: ws.tenantId, action: 'report.download_link_issued', targetId: r.body.id },
    });
    expect(audits).toHaveLength(1);
    // Two requests, two URLs, two audit rows.
    await call(ws.admin, 'GET', `/api/v1/reports/${r.body.id}`);
    expect(
      await owner.auditEvent.count({
        where: { tenantId: ws.tenantId, action: 'report.download_link_issued' },
      }),
    ).toBe(2);
  });

  it("another workspace's report is 404, with or without a valid id", async () => {
    const a = await h.workspace(withReports);
    const b = await h.workspace(withReports);
    const r = await request(a.admin, { type: 'TASKS' });
    await finish(a, r.body.id);
    expect((await call(b.admin, 'GET', `/api/v1/reports/${r.body.id}`)).status).toBe(404);
    expect((await call(b.admin, 'GET', `/api/v1/reports/${randomUUID()}`)).status).toBe(404);
    expect((await call(b.admin, 'GET', '/api/v1/reports/not-a-uuid')).status).toBe(404);
    const listed = await call<Schemas['ReportPage']>(b.admin, 'GET', '/api/v1/reports');
    expect(listed.body.data).toEqual([]);
  });

  it('a consultant may read (not request) the reports others made', async () => {
    const ws = await h.workspace(withReports);
    const consultant = await ws.as('CONSULTANT');
    const r = await request(ws.admin, { type: 'TASKS' });
    await finish(ws, r.body.id);
    const got = await call<Schemas['ReportDetail']>(
      consultant,
      'GET',
      `/api/v1/reports/${r.body.id}`,
    );
    expect(got.status).toBe(200);
    expect(got.body.download).not.toBeNull();
  });

  it('503 storage_unavailable, not a crash, when the object store is not configured', async () => {
    const env = loadAuthEnv({ ...process.env, NODE_ENV: 'test', REDIS_URL: inject('redisUrl') });
    const noStore = createAuthServer({ env, now: () => now });
    const saved = { ...process.env };
    for (const k of Object.keys(process.env)) if (k.startsWith('S3_')) delete process.env[k];
    try {
      const ws = await h.workspace(withReports);
      const r = await request(ws.admin, { type: 'TASKS' });
      await finish(ws, r.body.id);
      // Same session cookies, the server instance without object storage.
      const other = new Browser(noStore);
      for (const [k, v] of ws.admin.browser.cookies) other.cookies.set(k, v);
      const res = await other.fetch(`/api/v1/reports/${r.body.id}`);
      expect(res.status).toBe(503);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        'storage_unavailable',
      );
    } finally {
      Object.assign(process.env, saved);
      await noStore.close();
    }
  });

  it('lists newest first with cursor pagination', async () => {
    const ws = await h.workspace(withReports);
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) ids.push((await request(ws.admin, { type: 'TASKS' })).body.id);
    const p1 = await call<Schemas['ReportPage']>(ws.admin, 'GET', '/api/v1/reports?limit=2');
    expect(p1.body.data.map((x) => x.id)).toEqual([ids[2], ids[1]]);
    expect(p1.body.next_cursor).not.toBeNull();
    const p2 = await call<Schemas['ReportPage']>(
      ws.admin,
      'GET',
      `/api/v1/reports?limit=2&cursor=${p1.body.next_cursor}`,
    );
    expect(p2.body.data.map((x) => x.id)).toEqual([ids[0]]);
    expect(p2.body.next_cursor).toBeNull();
    expect((await call(ws.admin, 'GET', '/api/v1/reports?limit=0')).status).toBe(400);
  });
});
