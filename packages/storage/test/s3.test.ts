/**
 * The real S3 adapter against the local S3-compatible service from docker compose (pnpm infra:up).
 * Skipped, with the reason shown, when the service is not reachable, so a machine without Docker can
 * still run the suite.
 */
import { createHash, randomBytes } from 'node:crypto';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { beforeAll, describe, expect, it } from 'vitest';
import { createS3Storage, loadStorageConfig, type ObjectStorage } from '../src/index.js';

// The same root .env the other packages use; process variables win over it.
try {
  process.loadEnvFile(new URL('../../../.env', import.meta.url));
} catch {
  // no .env: the suite skips itself below
}

async function reachable(): Promise<boolean> {
  const endpoint = process.env.S3_ENDPOINT;
  if (!endpoint) return false;
  try {
    await fetch(endpoint, { signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
}
const live = await reachable();

describe.skipIf(!live)('S3 adapter (local object store)', () => {
  let storage: ObjectStorage;
  const key = `t/test-${randomBytes(4).toString('hex')}/reports/r.csv`;
  beforeAll(() => {
    storage = createS3Storage(loadStorageConfig());
  });

  it('puts, heads, reads, hashes, copies and deletes', async () => {
    const ref = { bucket: storage.buckets.reports, key };
    const body = Buffer.from('a,b\r\n1,2\r\n');
    expect(await storage.head(ref)).toBeNull();
    await storage.put(ref, body, { contentType: 'text/csv' });
    expect(await storage.head(ref)).toEqual({ sizeBytes: body.byteLength });
    expect(Buffer.from(await storage.readHead(ref, 3)).toString()).toBe('a,b');
    expect(await storage.sha256(ref)).toBe(createHash('sha256').update(body).digest('hex'));
    const opened = await storage.openStream(ref);
    const chunks: Buffer[] = [];
    for await (const c of opened!.stream) chunks.push(c as Buffer);
    expect(Buffer.concat(chunks).equals(body)).toBe(true);
    const copy = { bucket: storage.buckets.evidence, key };
    await storage.copy(ref, copy);
    expect(await storage.head(copy)).toEqual({ sizeBytes: body.byteLength });
    await storage.delete(copy);
    await storage.delete(ref);
    await storage.delete(ref);
    expect(await storage.head(ref)).toBeNull();
    expect(await storage.openStream(ref)).toBeNull();
  });

  it('a signed download link works without credentials, downloads as an attachment, and is signed for the key only', async () => {
    const ref = { bucket: storage.buckets.reports, key };
    await storage.put(ref, Buffer.from('secret-ish'), { contentType: 'text/csv' });
    try {
      const url = await storage.presignDownload(ref, { fileName: 'tasks "q".csv' });
      expect(new URL(url).searchParams.get('X-Amz-Expires')).toBe(
        String(storage.signedUrlTtlSeconds),
      );
      const ok = await fetch(url);
      expect(ok.status).toBe(200);
      expect(ok.headers.get('content-disposition')).toBe('attachment; filename="tasks _q_.csv"');
      expect(await ok.text()).toBe('secret-ish');
      // The same URL with another key is refused, and so is the bare object URL.
      expect((await fetch(url.replace('reports/r.csv', 'reports/other.csv'))).status).toBe(403);
      expect((await fetch(url.split('?')[0]!)).status).toBe(403);
    } finally {
      await storage.delete(ref);
    }
  });

  it('the object store refuses a signed link once its lifetime has passed (T02 / T11)', async () => {
    // The adapter signs with the configured lifetime (asserted above). This proves the other half: the
    // store enforces it. A link signed 10 minutes ago with a 5-minute lifetime, same key and credentials.
    const config = loadStorageConfig();
    const client = new S3Client({
      region: config.region,
      ...(config.endpoint ? { endpoint: config.endpoint } : {}),
      forcePathStyle: config.forcePathStyle,
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    });
    const ref = { bucket: storage.buckets.reports, key };
    await storage.put(ref, Buffer.from('expiring'), { contentType: 'text/plain' });
    try {
      const sign = (signingDate: Date) =>
        getSignedUrl(client, new GetObjectCommand({ Bucket: ref.bucket, Key: ref.key }), {
          expiresIn: config.signedUrlTtlSeconds,
          signingDate,
        });
      expect((await fetch(await sign(new Date()))).status).toBe(200);
      const lapsed = new Date(Date.now() - (config.signedUrlTtlSeconds + 300) * 1000);
      expect((await fetch(await sign(lapsed))).status).toBe(403);
    } finally {
      await storage.delete(ref);
      client.destroy();
    }
  });
});
