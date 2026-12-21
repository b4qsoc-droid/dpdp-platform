/**
 * End-to-end against the real local object store (RustFS from docker compose, `pnpm infra:up`):
 * signed PUT into quarantine, server-side verification, scan promotion, signed GET. Synthetic
 * bytes only. This proves the signed URLs and the S3 calls work, not just the fakes.
 */
import { randomUUID } from 'node:crypto';
import { withTenant, type TenantContext } from '@dpdp/database';
import { seedMembership, seedUser, type OwnerClient } from '@dpdp/database/test-support';
import { createS3Storage, loadStorageConfig } from '@dpdp/storage';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDownloadUrl,
  createEvidence,
  recordScanResult,
  reviewEvidence,
  startUpload,
} from '../src/index.js';
import {
  createTestTenant,
  ownerClient,
  tenantContextFor,
  type TestTenant,
} from './support/fixtures.js';
import { sha256Hex } from './support/memory-storage.js';

const storage = createS3Storage(loadStorageConfig());
const bytes = new TextEncoder().encode(`%PDF-1.7\n% synthetic ${randomUUID()}\n%%EOF\n`);

let owner: OwnerClient;
let T: TestTenant;
let ctx: TenantContext;
let reviewerId: string;

beforeAll(async () => {
  owner = ownerClient();
  T = await createTestTenant(owner);
  ctx = await tenantContextFor(T.tenantId);
  reviewerId = (await seedUser(owner)).id;
  await seedMembership(owner, T.tenantId, reviewerId, 'PRIVACY_OFFICER');
});

afterAll(async () => {
  await owner.$disconnect();
});

describe('real S3 round trip', () => {
  it('uploads through a signed URL, verifies, promotes after a CLEAN scan and serves a signed download', async () => {
    const actor = { userId: T.adminUserId };
    const started = await withTenant(ctx, (db) =>
      startUpload(db, ctx, actor, storage, {
        file_name: 'policy.pdf',
        size_bytes: bytes.length,
        sha256: sha256Hex(bytes),
      }),
    );

    // The signed PUT works with exactly the returned headers.
    const put = await fetch(started.upload.url, {
      method: 'PUT',
      headers: started.upload.headers,
      body: bytes,
    });
    expect(put.status).toBe(200);

    // A different body length is refused by the signature.
    const tampered = await fetch(started.upload.url, {
      method: 'PUT',
      headers: { ...started.upload.headers, 'content-length': String(bytes.length + 5) },
      body: new Uint8Array(bytes.length + 5),
    });
    expect(tampered.ok).toBe(false);

    const evidence = await withTenant(ctx, (db) =>
      createEvidence(db, ctx, actor, storage, {
        title: 'Policy',
        evidence_type: 'FILE',
        file_object_id: started.file_object_id,
        source: 'Manual upload',
        collected_at: new Date().toISOString(),
        links: [],
      }),
    );
    expect(evidence.file).toMatchObject({ mime_type: 'application/pdf', scan_status: 'PENDING' });

    // Not downloadable until scanned.
    await expect(
      withTenant(ctx, (db) => createDownloadUrl(db, ctx, storage, evidence.id)),
    ).rejects.toMatchObject({ code: 'file_not_ready' });

    await withTenant(ctx, (db) =>
      recordScanResult(db, ctx, storage, started.file_object_id, 'CLEAN'),
    );
    const file = await withTenant(ctx, (db) =>
      db.fileObject.findFirstOrThrow({ where: { id: started.file_object_id } }),
    );
    expect(file.bucket).toBe(storage.buckets.evidence);
    expect(
      await storage.head({ bucket: storage.buckets.quarantine, key: file.objectKey }),
    ).toBeNull();

    await withTenant(ctx, (db) =>
      reviewEvidence(db, ctx, { userId: reviewerId }, evidence.id, {
        decision: 'APPROVED',
        rationale: 'Synthetic review',
        valid_until: new Date(Date.now() + 86_400_000).toISOString(),
      }),
    );

    const { url } = await withTenant(ctx, (db) => createDownloadUrl(db, ctx, storage, evidence.id));
    const res = await fetch(url);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain('policy.pdf');
    expect(sha256Hex(new Uint8Array(await res.arrayBuffer()))).toBe(sha256Hex(bytes));

    // The object is private: the same key without a signature is refused.
    const bare = await fetch(url.split('?')[0]!);
    expect(bare.ok).toBe(false);
  });

  it('deletes an infected upload from storage', async () => {
    const infected = new TextEncoder().encode(`%PDF-1.7 ${randomUUID()}`);
    const actor = { userId: T.adminUserId };
    const started = await withTenant(ctx, (db) =>
      startUpload(db, ctx, actor, storage, {
        file_name: 'x.pdf',
        size_bytes: infected.length,
        sha256: sha256Hex(infected),
      }),
    );
    await fetch(started.upload.url, {
      method: 'PUT',
      headers: started.upload.headers,
      body: infected,
    });
    const file = await withTenant(ctx, (db) =>
      db.fileObject.findFirstOrThrow({ where: { id: started.file_object_id } }),
    );
    expect(await storage.head({ bucket: file.bucket, key: file.objectKey })).not.toBeNull();
    await withTenant(ctx, (db) =>
      recordScanResult(db, ctx, storage, started.file_object_id, 'INFECTED'),
    );
    expect(await storage.head({ bucket: file.bucket, key: file.objectKey })).toBeNull();
  });
});
