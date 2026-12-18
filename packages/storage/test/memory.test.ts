import { describe, expect, it } from 'vitest';
import { createMemoryStorage } from '../src/index.js';
import { loadStorageConfig } from '../src/s3.js';

const ref = (s: ReturnType<typeof createMemoryStorage>) => ({
  bucket: s.buckets.reports,
  key: 't/tenant-1/reports/r1.csv',
});

describe('memory storage (the test fake)', () => {
  it('stores, heads, reads, hashes, copies and deletes', async () => {
    const s = createMemoryStorage();
    const body = new TextEncoder().encode('hello');
    expect(await s.head(ref(s))).toBeNull();
    await s.put(ref(s), body, { contentType: 'text/plain' });
    expect(await s.head(ref(s))).toEqual({ sizeBytes: 5 });
    expect(Buffer.from(await s.readHead(ref(s), 2)).toString()).toBe('he');
    // SHA-256 of "hello".
    expect(await s.sha256(ref(s))).toBe(
      '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
    );
    const copy = { bucket: s.buckets.evidence, key: 't/tenant-1/x' };
    await s.copy(ref(s), copy);
    expect(s.keys(s.buckets.evidence)).toEqual([copy.key]);
    await s.delete(ref(s));
    await s.delete(ref(s)); // deleting a missing object is not an error
    expect(await s.head(ref(s))).toBeNull();
    expect(await s.openStream(ref(s))).toBeNull();
    await expect(s.sha256(ref(s))).rejects.toThrow();
  });

  it('streams the stored bytes', async () => {
    const s = createMemoryStorage();
    await s.put(ref(s), new TextEncoder().encode('stream me'), { contentType: 'text/plain' });
    const opened = await s.openStream(ref(s));
    const chunks: Buffer[] = [];
    for await (const c of opened!.stream) chunks.push(c as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe('stream me');
    expect(opened!.sizeBytes).toBe(9);
  });

  it('signed download URLs expire after the configured TTL from the injected clock', async () => {
    const now = new Date('2026-12-18T10:00:00.000Z');
    const s = createMemoryStorage({ signedUrlTtlSeconds: 120, now: () => now });
    const url = await s.presignDownload(ref(s), { fileName: 'tasks.csv' });
    expect(url).toContain('expires=2026-12-18T10:02:00.000Z');
    expect(s.signed.at(-1)).toMatchObject({ fileName: 'tasks.csv' });
  });
});

describe('loadStorageConfig', () => {
  const base = {
    S3_REGION: 'ap-south-1',
    S3_ACCESS_KEY_ID: 'k',
    S3_SECRET_ACCESS_KEY: 's',
    S3_BUCKET_QUARANTINE: 'q',
    S3_BUCKET_EVIDENCE: 'e',
    S3_BUCKET_REPORTS: 'r',
  };
  it('reads the variables and defaults the signed-URL lifetime to 5 minutes', () => {
    expect(loadStorageConfig(base)).toMatchObject({
      region: 'ap-south-1',
      signedUrlTtlSeconds: 300,
      forcePathStyle: false,
      buckets: { quarantine: 'q', evidence: 'e', reports: 'r' },
    });
  });
  it('names the missing variable, never a value', () => {
    expect(() => loadStorageConfig({ ...base, S3_BUCKET_REPORTS: '' })).toThrow(
      'S3_BUCKET_REPORTS is not set',
    );
  });
  it('refuses a signed-URL lifetime outside 30 to 900 seconds', () => {
    for (const bad of ['5', '3600', 'abc']) {
      expect(() => loadStorageConfig({ ...base, S3_SIGNED_URL_TTL_SECONDS: bad })).toThrow(
        'S3_SIGNED_URL_TTL_SECONDS',
      );
    }
  });
});
