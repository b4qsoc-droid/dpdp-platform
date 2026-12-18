/**
 * M34 report jobs in the worker: real Postgres (RLS, triggers) and BullMQ job arguments, an in-memory object
 * store and a fake PDF renderer (the real Chromium renderer has its own test in pdf.test.ts).
 */
import { createHash } from 'node:crypto';
import { createMemoryStorage, type MemoryStorage } from '@dpdp/storage';
import type { OwnerClient } from '@dpdp/database/test-support';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFakePdfRenderer } from '../src/pdf.js';
import { processReportJob, type ReportDeps } from '../src/reports.js';
import {
  clearPendingOutbox,
  fakeJob,
  newTenant,
  ownerClient,
  queueReport,
  seedAssessment,
  type TestTenant,
} from './support/helpers.js';

let owner: OwnerClient;
let storage: MemoryStorage;
let pdf: ReturnType<typeof createFakePdfRenderer>;
let deps: ReportDeps;
let tenantA: TestTenant;
let tenantB: TestTenant;
let seeded: Awaited<ReturnType<typeof seedAssessment>>;

const job = (tenantId: string, reportId: string, attemptsMade = 0) =>
  fakeJob({ tenantId, reportId }, reportId, attemptsMade);

beforeAll(async () => {
  owner = ownerClient();
  storage = createMemoryStorage();
  pdf = createFakePdfRenderer();
  deps = { storage, pdf, now: () => new Date('2026-12-18T10:00:00.000Z') };
  tenantA = await newTenant(owner);
  tenantB = await newTenant(owner);
  seeded = await seedAssessment(owner, tenantA.tenantId, tenantA.adminId, [
    'GAP',
    'VERIFIED',
    'UNKNOWN',
  ]);
  await owner.task.createMany({
    data: [
      {
        tenantId: tenantA.tenantId,
        title: '+SUM(1+1)',
        status: 'OPEN',
        dueAt: new Date('2026-12-01T00:00:00Z'),
        assigneeUserId: tenantA.adminId,
      },
      { tenantId: tenantA.tenantId, title: 'Done task', status: 'DONE' },
    ],
  });
});
afterAll(async () => {
  await clearPendingOutbox(owner);
  await owner.$disconnect();
});

const stored = (reportId: string) =>
  owner.reportSnapshot.findUniqueOrThrow({
    where: { id: reportId },
    include: { fileObject: true },
  });
const read = (bucket: string, key: string) =>
  Buffer.from(storage.read({ bucket, key }) ?? new Uint8Array()).toString('utf8');

describe('CSV reports', () => {
  it('controls register: header facts, formula-safe cells, content hash, file record, audit and report.ready', async () => {
    const id = await queueReport(owner, tenantA.tenantId, tenantA.adminId, 'CONTROL_MATRIX');
    const outcome = await processReportJob(job(tenantA.tenantId, id), deps);
    expect(outcome.status).toBe('succeeded');

    const row = await stored(id);
    expect(row.status).toBe('SUCCEEDED');
    expect(row.rowCount).toBe(3);
    expect(row.generatedAt).toEqual(new Date('2026-12-18T10:00:00.000Z'));
    const file = row.fileObject!;
    expect(file).toMatchObject({ purpose: 'REPORT', mimeType: 'text/csv', bucket: 'mem-reports' });
    expect(file.objectKey).toBe(`t/${tenantA.tenantId}/reports/${id}.csv`);
    const text = read(file.bucket, file.objectKey);
    // The hash on the snapshot is the hash of the stored bytes.
    expect(row.sha256).toBe(createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex'));
    expect(file.sha256).toBe(row.sha256);
    expect(Number(file.sizeBytes)).toBe(Buffer.byteLength(text));
    // Workspace, generated_at UTC and catalogue version are on every report.
    expect(text).toContain('Workspace,Tenant ');
    expect(text).toContain('Generated at (UTC),2026-12-18T10:00:00.000Z');
    expect(text).toContain(`Catalogue version,${seeded.catalogueLabel}`);
    // A formula in a title is neutralised; nothing starts with = + - @.
    expect(text).toContain(`"'=HYPERLINK(""http://example.invalid"",""click"")"`);
    expect(text).toContain('TEST-CTL-2');
    // A VERIFIED control with no valid evidence is shown as EXPIRED, as on screen.
    expect(text).toMatch(/TEST-CTL-2,.*,EXPIRED,/);

    const audit = await owner.auditEvent.findMany({
      where: { tenantId: tenantA.tenantId, targetId: id },
      select: { action: true, actorType: true },
    });
    expect(audit.map((a) => a.action)).toContain('report.generated');
    expect(audit.find((a) => a.action === 'report.generated')!.actorType).toBe('SYSTEM');
    const ready = await owner.outboxEvent.findFirstOrThrow({
      where: { tenantId: tenantA.tenantId, eventType: 'report.ready', aggregateId: id },
    });
    expect(ready.payload).toMatchObject({ data: { report_id: id } });
  });

  it('tasks: ids for people, overdue flag, formula-safe', async () => {
    const id = await queueReport(owner, tenantA.tenantId, tenantA.adminId, 'TASK_REGISTER');
    expect((await processReportJob(job(tenantA.tenantId, id), deps)).status).toBe('succeeded');
    const row = await stored(id);
    const text = read(row.fileObject!.bucket, row.fileObject!.objectKey);
    expect(row.rowCount).toBe(2);
    expect(text).toContain("'+SUM(1+1)");
    expect(text).toContain(tenantA.adminId);
    expect(text).not.toContain(tenantA.adminEmail); // people appear as ids only
    expect(text).toMatch(/'\+SUM\(1\+1\),.*,OPEN,.*,true,/);
  });

  it('audit trail: only the asked date range, hash chain included, no IP or browser hash', async () => {
    await owner.auditEvent.create({
      data: {
        tenantId: tenantA.tenantId,
        actorType: 'USER',
        actorId: tenantA.adminId,
        action: 'synthetic.in_range',
        ipHash: 'iphash-should-not-be-exported',
        userAgentHash: 'uahash-should-not-be-exported',
      },
    });
    const id = await queueReport(owner, tenantA.tenantId, tenantA.adminId, 'AUDIT_LOG', {
      from: '2020-01-01T00:00:00.000Z',
      to: '2020-01-02T00:00:00.000Z',
    });
    await processReportJob(job(tenantA.tenantId, id), deps);
    const empty = await stored(id);
    expect(empty.rowCount).toBe(0);

    const wide = await queueReport(owner, tenantA.tenantId, tenantA.adminId, 'AUDIT_LOG', {
      from: '2020-01-01T00:00:00.000Z',
      to: '2030-01-01T00:00:00.000Z',
    });
    await processReportJob(job(tenantA.tenantId, wide), deps);
    const row = await stored(wide);
    const text = read(row.fileObject!.bucket, row.fileObject!.objectKey);
    expect(text).toContain('synthetic.in_range');
    expect(text).toContain('seq,occurred_at,actor_type');
    expect(text).toMatch(/prev_hash,hash/);
    expect(text).not.toContain('iphash-should-not-be-exported');
    expect(text).not.toContain('uahash-should-not-be-exported');
    expect(row.rowCount).toBeGreaterThan(0);
  });
});

describe('PDF readiness report', () => {
  it('renders HTML with the label, workspace, catalogue version and blockers, and stores a ReadinessResult', async () => {
    const id = await queueReport(owner, tenantA.tenantId, tenantA.adminId, 'READINESS');
    expect((await processReportJob(job(tenantA.tenantId, id), deps)).status).toBe('succeeded');
    const html = pdf.rendered.at(-1)!;
    expect(html).toContain('Readiness score, not a legal opinion');
    expect(html).toContain('Generated at (UTC)');
    expect(html).toContain('2026-12-18T10:00:00.000Z');
    expect(html).toContain(seeded.catalogueLabel.replace(/^.* version /, ''));
    expect(html).toContain('TEST-CTL-1'); // a mandatory control that is open is listed as a blocker
    expect(html).toContain("default-src 'none'"); // CSP: nothing may be fetched
    expect(html).not.toMatch(/<script|<link|<img|src=/i);

    const row = await stored(id);
    expect(row.format).toBe('PDF');
    expect(read(row.fileObject!.bucket, row.fileObject!.objectKey)).toContain('%PDF-');
    expect(row.limitations).toContain('Readiness score, not a legal opinion');
    const snapshot = await owner.readinessResult.findFirstOrThrow({
      where: { tenantId: tenantA.tenantId, details: { path: ['trigger_event_id'], equals: id } },
    });
    expect(snapshot.computedById).toBeNull();
    expect(html).toContain(snapshot.id);
  });

  it('escapes anything dynamic (a hostile workspace name cannot inject markup)', async () => {
    const evil = await newTenant(owner);
    await owner.tenant.update({
      where: { id: evil.tenantId },
      data: { name: '<script>alert(1)</script><img src=x onerror=alert(2)>' },
    });
    await seedAssessment(owner, evil.tenantId, evil.adminId, ['GAP']);
    const id = await queueReport(owner, evil.tenantId, evil.adminId, 'READINESS');
    await processReportJob(job(evil.tenantId, id), deps);
    const html = pdf.rendered.at(-1)!;
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;');
  });
});

describe('failures, repeats and isolation', () => {
  it('a readiness report with no assessment fails at once with a machine code and no file', async () => {
    const id = await queueReport(owner, tenantB.tenantId, tenantB.adminId, 'READINESS');
    const outcome = await processReportJob(job(tenantB.tenantId, id), deps);
    expect(outcome).toEqual({ status: 'failed', code: 'no_assessment' });
    const row = await stored(id);
    expect(row).toMatchObject({ status: 'FAILED', errorCode: 'no_assessment', fileObjectId: null });
    const audit = await owner.auditEvent.findMany({
      where: { tenantId: tenantB.tenantId, action: 'report.failed' },
    });
    expect(audit).toHaveLength(1);
  });

  it('running a finished report again changes nothing', async () => {
    const id = await queueReport(owner, tenantA.tenantId, tenantA.adminId, 'TASK_REGISTER');
    await processReportJob(job(tenantA.tenantId, id), deps);
    const before = await stored(id);
    const again = await processReportJob(job(tenantA.tenantId, id, 1), deps);
    expect(again).toEqual({ status: 'skipped', code: 'already_done' });
    const after = await stored(id);
    expect(after.sha256).toBe(before.sha256);
    expect(after.fileObjectId).toBe(before.fileObjectId);
  });

  it("another tenant's job cannot generate or even see a report of this tenant", async () => {
    const id = await queueReport(owner, tenantA.tenantId, tenantA.adminId, 'TASK_REGISTER');
    const outcome = await processReportJob(job(tenantB.tenantId, id), deps);
    expect(outcome).toEqual({ status: 'skipped', code: 'not_found' });
    expect((await stored(id)).status).toBe('QUEUED');
  });

  it('a generated snapshot cannot be changed or deleted, even by the owner role (trigger)', async () => {
    const id = await queueReport(owner, tenantA.tenantId, tenantA.adminId, 'TASK_REGISTER');
    await processReportJob(job(tenantA.tenantId, id), deps);
    await expect(
      owner.reportSnapshot.update({ where: { id }, data: { sha256: 'f'.repeat(64) } }),
    ).rejects.toThrow(/cannot be changed/);
    await expect(owner.reportSnapshot.delete({ where: { id } })).rejects.toThrow(
      /cannot be deleted/,
    );
  });

  it('the request of a queued snapshot cannot be rewritten either', async () => {
    const id = await queueReport(owner, tenantA.tenantId, tenantA.adminId, 'TASK_REGISTER');
    await expect(
      owner.reportSnapshot.update({ where: { id }, data: { reportType: 'AUDIT_LOG' } }),
    ).rejects.toThrow(/request of report snapshot/);
  });
});
