/**
 * Malware scanning queue: the sweep that finds uploads, the job that streams quarantined objects to a
 * scanner and records the verdict through the ScanResultRecorder interface. Real Postgres; in-memory object
 * store; the FakeScanner (it detects nothing real). INFECTED is quarantined: the object is gone and never
 * reaches the evidence bucket.
 */
import { listPendingFileScans } from '@dpdp/database';
import type { OwnerClient } from '@dpdp/database/test-support';
import { createMemoryStorage, type MemoryStorage } from '@dpdp/storage';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JobError } from '../src/errors.js';
import { createInterimScanRecorder, type ScanResultRecorder } from '../src/files/recorder.js';
import { processFileScanJob, runFileScanSweep } from '../src/files/scan-job.js';
import { FAKE_ERROR_MARKER, FAKE_INFECTED_MARKER, FakeScanner } from '../src/files/scanner.js';
import type { Queues } from '../src/queues.js';
import {
  clearPendingOutbox,
  fakeJob,
  newTenant,
  ownerClient,
  testEnv,
  testQueues,
  type TestTenant,
} from './support/helpers.js';

let owner: OwnerClient;
let storage: MemoryStorage;
let queues: Queues;
let tenantA: TestTenant;
let tenantB: TestTenant;
const env = testEnv();
const now = new Date();

beforeAll(async () => {
  owner = ownerClient();
  queues = testQueues(env);
  storage = createMemoryStorage();
  tenantA = await newTenant(owner);
  tenantB = await newTenant(owner);
});
afterAll(async () => {
  await queues.close();
  await clearPendingOutbox(owner);
  await owner.$disconnect();
});

async function upload(
  tenant: TestTenant,
  body: string | null,
  opts: {
    purpose?: 'EVIDENCE' | 'REPORT';
    scanStatus?: 'PENDING' | 'CLEAN' | 'ERROR';
    scannedAt?: Date;
  } = {},
) {
  const id = randomUUID();
  const key = `t/${tenant.tenantId}/evidence/${id}`;
  const bytes = Buffer.from(body ?? '');
  const row = await owner.fileObject.create({
    data: {
      id,
      tenantId: tenant.tenantId,
      purpose: opts.purpose ?? 'EVIDENCE',
      bucket: storage.buckets.quarantine,
      objectKey: key,
      sha256: 'a'.repeat(64),
      sizeBytes: BigInt(Math.max(bytes.length, 1)),
      mimeType: 'text/plain',
      displayName: 'synthetic.txt',
      scanStatus: opts.scanStatus ?? 'PENDING',
      scannedAt: opts.scannedAt ?? null,
    },
  });
  if (body !== null) storage.seed({ bucket: row.bucket, key }, bytes);
  return { id, key };
}

const run = (
  tenant: TestTenant,
  fileObjectId: string,
  deps: Partial<Parameters<typeof processFileScanJob>[1]> = {},
) =>
  processFileScanJob(fakeJob({ tenantId: tenant.tenantId, fileObjectId }, fileObjectId) as never, {
    storage,
    scanner: new FakeScanner(),
    recorder: createInterimScanRecorder(),
    now: () => now,
    ...deps,
  });
const row = (id: string) => owner.fileObject.findUniqueOrThrow({ where: { id } });
const audits = (tenant: TestTenant, id: string) =>
  owner.auditEvent
    .findMany({ where: { tenantId: tenant.tenantId, targetId: id }, orderBy: { seq: 'asc' } })
    .then((r) => r.map((a) => a.action));

describe('scan job', () => {
  it('CLEAN: the object moves from quarantine to the evidence bucket and the row says CLEAN', async () => {
    const f = await upload(tenantA, 'harmless synthetic text');
    expect(await run(tenantA, f.id)).toEqual({ status: 'scanned', verdict: 'CLEAN' });
    const after = await row(f.id);
    expect(after).toMatchObject({ scanStatus: 'CLEAN', bucket: storage.buckets.evidence });
    expect(after.scannedAt).toEqual(now);
    expect(storage.read({ bucket: storage.buckets.quarantine, key: f.key })).toBeNull();
    expect(storage.read({ bucket: storage.buckets.evidence, key: f.key })).not.toBeNull();
    expect(await audits(tenantA, f.id)).toEqual(['file.scanned']);
  });

  it('INFECTED: quarantined for good — the object is deleted, never copied out, and the audit says so', async () => {
    const f = await upload(tenantA, `x ${FAKE_INFECTED_MARKER} x`);
    expect(await run(tenantA, f.id)).toEqual({ status: 'scanned', verdict: 'INFECTED' });
    expect(await row(f.id)).toMatchObject({
      scanStatus: 'INFECTED',
      bucket: storage.buckets.quarantine,
    });
    expect(storage.read({ bucket: storage.buckets.quarantine, key: f.key })).toBeNull();
    expect(storage.read({ bucket: storage.buckets.evidence, key: f.key })).toBeNull();
    expect(await audits(tenantA, f.id)).toEqual(['file.scanned', 'file.quarantined']);
  });

  it('ERROR: the object stays in quarantine and the file waits for a retry', async () => {
    const f = await upload(tenantA, `x ${FAKE_ERROR_MARKER}`);
    expect(await run(tenantA, f.id)).toEqual({ status: 'scanned', verdict: 'ERROR' });
    expect(await row(f.id)).toMatchObject({ scanStatus: 'ERROR' });
    expect(storage.read({ bucket: storage.buckets.quarantine, key: f.key })).not.toBeNull();
    expect(storage.read({ bucket: storage.buckets.evidence, key: f.key })).toBeNull();
  });

  it('an upload whose bytes have not arrived is skipped and stays PENDING', async () => {
    const f = await upload(tenantA, null);
    expect(await run(tenantA, f.id)).toEqual({ status: 'skipped', reason: 'not_uploaded_yet' });
    expect((await row(f.id)).scanStatus).toBe('PENDING');
  });

  it('a scanner that cannot be reached throws and leaves the status alone', async () => {
    const f = await upload(tenantA, 'text');
    const scanner = new FakeScanner();
    scanner.unavailable = true;
    await expect(run(tenantA, f.id, { scanner })).rejects.toMatchObject({
      code: 'scanner_unavailable',
    });
    await expect(run(tenantA, f.id, { scanner })).rejects.toBeInstanceOf(JobError);
    expect((await row(f.id)).scanStatus).toBe('PENDING');
    expect(storage.read({ bucket: storage.buckets.quarantine, key: f.key })).not.toBeNull();
  });

  it('a final verdict is never overwritten; a repeat is a no-op', async () => {
    const f = await upload(tenantA, 'text');
    await run(tenantA, f.id);
    expect(await run(tenantA, f.id)).toEqual({ status: 'skipped', reason: 'already_final' });
    expect(await audits(tenantA, f.id)).toEqual(['file.scanned']);
  });

  it("another tenant's job cannot scan or touch this tenant's file", async () => {
    const f = await upload(tenantA, `x ${FAKE_INFECTED_MARKER}`);
    expect(await run(tenantB, f.id)).toEqual({ status: 'skipped', reason: 'not_found' });
    expect((await row(f.id)).scanStatus).toBe('PENDING');
    expect(storage.read({ bucket: storage.buckets.quarantine, key: f.key })).not.toBeNull();
  });

  it('records through the ScanResultRecorder interface (D3 plugs in here)', async () => {
    const f = await upload(tenantA, 'text');
    const calls: { file: string; verdict: string; tenant: string }[] = [];
    const recorder: ScanResultRecorder = {
      async record(db, ctx, _storage, fileObjectId, verdict) {
        calls.push({ file: fileObjectId, verdict, tenant: ctx.tenantId });
        await db.fileObject.update({
          where: { tenantId_id: { tenantId: ctx.tenantId, id: fileObjectId } },
          data: { scanStatus: verdict, scannedAt: now },
        });
      },
    };
    await run(tenantA, f.id, { recorder });
    expect(calls).toEqual([{ file: f.id, verdict: 'CLEAN', tenant: tenantA.tenantId }]);
  });
});

describe('sweep', () => {
  it('lists PENDING uploads (and ERROR ones after 10 minutes), not reports, final files or closed tenants', async () => {
    const t = await newTenant(owner);
    const pending = await upload(t, 'a');
    const errorRecent = await upload(t, 'b', { scanStatus: 'ERROR', scannedAt: new Date() });
    const errorOld = await upload(t, 'c', {
      scanStatus: 'ERROR',
      scannedAt: new Date(Date.now() - 20 * 60_000),
    });
    const clean = await upload(t, 'd', { scanStatus: 'CLEAN', scannedAt: new Date() });
    const report = await upload(t, 'e', { purpose: 'REPORT' });
    const closed = await newTenant(owner, 'CLOSED');
    const inClosed = await upload(closed, 'f');

    const listed = (await listPendingFileScans(new Date(), 500)).map((p) => p.fileObjectId);
    expect(listed).toContain(pending.id);
    expect(listed).toContain(errorOld.id);
    for (const f of [errorRecent, clean, report, inClosed]) expect(listed).not.toContain(f.id);
  });

  it('adds one job per file with the file id as job id, so a file is queued at most once', async () => {
    const t = await newTenant(owner);
    const f = await upload(t, 'a');
    await runFileScanSweep(env, queues);
    await runFileScanSweep(env, queues);
    const job = await queues.files.getJob(f.id);
    expect(job?.data).toMatchObject({ tenantId: t.tenantId, fileObjectId: f.id });
    const waiting = await queues.files.getJobs(['waiting']);
    expect(waiting.filter((j) => j.id === f.id)).toHaveLength(1);
  });
});
