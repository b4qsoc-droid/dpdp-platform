/**
 * The scan pipeline end to end against D3's evidence lifecycle: the worker's scan job records its verdict
 * through governance's recordScanResult (governanceScanRecorder), and the evidence reviewer's rules follow.
 *   - an upload sits PENDING and cannot be approved until it is scanned CLEAN (409 file_not_ready);
 *   - CLEAN moves the object to the evidence bucket and the evidence becomes approvable;
 *   - INFECTED deletes the object and the evidence can never be approved.
 * The first group uses the FakeScanner (marker strings; it detects nothing real). The second group sends the
 * standard EICAR antivirus test string through REAL ClamAV and is skipped, with the reason, when no clamd
 * answers (docker compose --profile scan up -d clamav).
 */
import { createHash, randomUUID } from 'node:crypto';
import net from 'node:net';
import { withTenantJob, type TenantContext } from '@dpdp/database';
import { createEvidence, reviewEvidence, startUpload, type EvidenceCreate } from '@dpdp/governance';
import { loadRootEnv } from '@dpdp/database/test-support';
import type { OwnerClient } from '@dpdp/database/test-support';
import { createMemoryStorage, type MemoryStorage } from '@dpdp/storage';
import { seedMembership, seedUser } from '@dpdp/database/test-support';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ClamAvScanner } from '../src/files/clamav.js';
import { governanceScanRecorder } from '../src/files/recorder.js';
import { processFileScanJob } from '../src/files/scan-job.js';
import { FAKE_INFECTED_MARKER, FakeScanner, type FileScanner } from '../src/files/scanner.js';
import { fakeJob, newTenant, ownerClient, type TestTenant } from './support/helpers.js';

loadRootEnv();
const host = process.env.CLAMAV_HOST ?? 'localhost';
const port = Number(process.env.CLAMAV_PORT ?? process.env.CLAMAV_HOST_PORT ?? 3310);
function ping(): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(3000, () => done(false));
    socket.on('error', () => done(false));
    socket.on('connect', () => socket.write('zPING\0'));
    socket.on('data', (d) => done(d.toString().startsWith('PONG')));
  });
}
const clamLive = await ping();

const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

let owner: OwnerClient;
let storage: MemoryStorage;
let tenant: TestTenant;
let reviewerId: string;
const now = new Date();

beforeAll(async () => {
  owner = ownerClient();
  storage = createMemoryStorage();
  tenant = await newTenant(owner);
  const reviewer = await seedUser(owner);
  await seedMembership(owner, tenant.tenantId, reviewer.id, 'PRIVACY_OFFICER');
  reviewerId = reviewer.id;
});
afterAll(async () => {
  await owner.$disconnect();
});

const asTenant = <T>(
  fn: (db: Parameters<Parameters<typeof withTenantJob>[1]>[0], ctx: TenantContext) => Promise<T>,
) => withTenantJob({ tenantId: tenant.tenantId, requestId: randomUUID(), triggeredBy: null }, fn);

/** An evidence record with an uploaded .txt file (still in quarantine, PENDING). */
async function submitted(content: string) {
  const bytes = new TextEncoder().encode(content);
  const started = await asTenant((db, ctx) =>
    startUpload(db, ctx, { userId: tenant.adminId }, storage, {
      file_name: 'synthetic-note.txt',
      size_bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    }),
  );
  const file = await owner.fileObject.findUniqueOrThrow({ where: { id: started.file_object_id } });
  storage.seed({ bucket: file.bucket, key: file.objectKey }, bytes);
  const input: EvidenceCreate = {
    title: 'Synthetic note',
    evidence_type: 'FILE',
    file_object_id: file.id,
    source: 'Test upload',
    collected_at: new Date(now.getTime() - 3600_000).toISOString(),
    links: [],
  };
  const evidence = await asTenant((db, ctx) =>
    createEvidence(db, ctx, { userId: tenant.adminId }, storage, input, now),
  );
  return { fileId: file.id, key: file.objectKey, evidenceId: evidence.id };
}

const scan = (fileId: string, scanner: FileScanner) =>
  processFileScanJob(
    fakeJob({ tenantId: tenant.tenantId, fileObjectId: fileId }, fileId) as never,
    {
      storage,
      scanner,
      recorder: governanceScanRecorder,
      now: () => now,
    },
  );

const approve = (evidenceId: string) =>
  asTenant((db, ctx) =>
    reviewEvidence(
      db,
      ctx,
      { userId: reviewerId },
      evidenceId,
      { decision: 'APPROVED', rationale: 'Looks right' },
      now,
    ),
  );

const evidenceKey = (key: string) => ({ bucket: storage.buckets.evidence, key });
const quarantineKey = (key: string) => ({ bucket: storage.buckets.quarantine, key });

describe('FakeScanner + governance recorder', () => {
  it('pending scan: the evidence cannot be approved; after CLEAN it can', async () => {
    const e = await submitted('Synthetic, harmless content.');
    await expect(approve(e.evidenceId)).rejects.toMatchObject({ code: 'file_not_ready' });

    expect(await scan(e.fileId, new FakeScanner())).toEqual({
      status: 'scanned',
      verdict: 'CLEAN',
    });
    expect(await owner.fileObject.findUniqueOrThrow({ where: { id: e.fileId } })).toMatchObject({
      scanStatus: 'CLEAN',
      bucket: storage.buckets.evidence,
    });
    expect(storage.read(evidenceKey(e.key))).not.toBeNull();
    expect(storage.read(quarantineKey(e.key))).toBeNull();
    await expect(approve(e.evidenceId)).resolves.toMatchObject({ status: 'ACCEPTED' });
  });

  it('INFECTED: the object is deleted and the evidence can never be approved', async () => {
    const e = await submitted(`synthetic ${FAKE_INFECTED_MARKER}`);
    expect(await scan(e.fileId, new FakeScanner())).toEqual({
      status: 'scanned',
      verdict: 'INFECTED',
    });
    expect(storage.read(quarantineKey(e.key))).toBeNull();
    expect(storage.read(evidenceKey(e.key))).toBeNull();
    expect((await owner.fileObject.findUniqueOrThrow({ where: { id: e.fileId } })).scanStatus).toBe(
      'INFECTED',
    );
    await expect(approve(e.evidenceId)).rejects.toMatchObject({ code: 'file_not_ready' });
    const actions = (
      await owner.auditEvent.findMany({
        where: { tenantId: tenant.tenantId, targetId: e.fileId },
        orderBy: { seq: 'asc' },
      })
    ).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['file.scanned', 'file.quarantined']));
  });
});

describe.skipIf(!clamLive)('real ClamAV + governance recorder', () => {
  const clam = new ClamAvScanner(host, port, 60_000);

  it('ordinary content scans CLEAN and becomes approvable', async () => {
    const e = await submitted('Synthetic, harmless content.\n');
    expect(await scan(e.fileId, clam)).toEqual({ status: 'scanned', verdict: 'CLEAN' });
    await expect(approve(e.evidenceId)).resolves.toMatchObject({ status: 'ACCEPTED' });
  });

  it('the standard EICAR test string is flagged INFECTED, the object is deleted, and it cannot be approved', async () => {
    const e = await submitted(EICAR);
    expect(await scan(e.fileId, clam)).toEqual({ status: 'scanned', verdict: 'INFECTED' });
    expect(storage.read(quarantineKey(e.key))).toBeNull();
    expect(storage.read(evidenceKey(e.key))).toBeNull();
    await expect(approve(e.evidenceId)).rejects.toMatchObject({ code: 'file_not_ready' });
  });
});
