/**
 * In-memory ObjectStorage for tests. It is a fake, not a storage service: nothing is persisted and the
 * "signed" URLs are plain markers (`memory://bucket/key?expires=...`) that carry no secret.
 */
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import type { ObjectRef, ObjectStorage, SignedUpload } from './types.js';

export interface MemoryStorage extends ObjectStorage {
  /** Test helper: the stored bytes, or null. */
  read(ref: ObjectRef): Uint8Array | null;
  /** Test helper: puts bytes as if a client had uploaded them to a presigned URL. */
  seed(ref: ObjectRef, body: Uint8Array): void;
  keys(bucket: string): string[];
  /** Every signed URL handed out, newest last (test assertions on expiry). */
  readonly signed: { ref: ObjectRef; fileName: string; expiresAt: Date }[];
}

export function createMemoryStorage(
  options: { signedUrlTtlSeconds?: number; now?: () => Date } = {},
): MemoryStorage {
  const ttl = options.signedUrlTtlSeconds ?? 300;
  const now = options.now ?? (() => new Date());
  const objects = new Map<string, Uint8Array>();
  const id = (ref: ObjectRef) => `${ref.bucket}\u0000${ref.key}`;
  const signed: MemoryStorage['signed'] = [];
  return {
    buckets: { quarantine: 'mem-quarantine', evidence: 'mem-evidence', reports: 'mem-reports' },
    signedUrlTtlSeconds: ttl,
    signed,
    read: (ref) => objects.get(id(ref)) ?? null,
    seed: (ref, body) => void objects.set(id(ref), body),
    keys: (bucket) =>
      [...objects.keys()]
        .filter((k) => k.startsWith(`${bucket}\u0000`))
        .map((k) => k.split('\u0000')[1]!),
    ping: () => Promise.resolve(),
    put(ref, body) {
      objects.set(id(ref), Uint8Array.from(body));
      return Promise.resolve();
    },
    presignUpload(ref, opts): Promise<SignedUpload> {
      return Promise.resolve({
        url: `memory://${ref.bucket}/${ref.key}?upload=1`,
        headers: { 'content-type': opts.contentType, 'content-length': String(opts.sizeBytes) },
      });
    },
    presignDownload(ref, opts) {
      const expiresAt = new Date(now().getTime() + ttl * 1000);
      signed.push({ ref, fileName: opts.fileName, expiresAt });
      return Promise.resolve(
        `memory://${ref.bucket}/${ref.key}?expires=${expiresAt.toISOString()}`,
      );
    },
    head(ref) {
      const body = objects.get(id(ref));
      return Promise.resolve(body ? { sizeBytes: body.byteLength } : null);
    },
    readHead(ref, bytes) {
      return Promise.resolve((objects.get(id(ref)) ?? new Uint8Array()).slice(0, bytes));
    },
    openStream(ref) {
      const body = objects.get(id(ref));
      return Promise.resolve(
        body ? { stream: Readable.from([Buffer.from(body)]), sizeBytes: body.byteLength } : null,
      );
    },
    sha256(ref) {
      const body = objects.get(id(ref));
      if (!body) return Promise.reject(new Error('NoSuchKey'));
      return Promise.resolve(createHash('sha256').update(body).digest('hex'));
    },
    copy(from, to) {
      const body = objects.get(id(from));
      if (!body) return Promise.reject(new Error('NoSuchKey'));
      objects.set(id(to), body);
      return Promise.resolve();
    },
    delete(ref) {
      objects.delete(id(ref));
      return Promise.resolve();
    },
  };
}
