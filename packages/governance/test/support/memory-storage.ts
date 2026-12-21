/** In-memory ObjectStorage for tests: deterministic, no network. Never used by application code. */
import { createHash } from 'node:crypto';
import type { ObjectRef, ObjectStorage } from '../../src/storage/types.js';

export interface MemoryStorage extends ObjectStorage {
  put(ref: ObjectRef, bytes: Uint8Array): void;
  has(ref: ObjectRef): boolean;
  signed: { upload: string[]; download: string[] };
}

export function createMemoryStorage(): MemoryStorage {
  const objects = new Map<string, Uint8Array>();
  const id = (r: ObjectRef) => `${r.bucket}/${r.key}`;
  const signed = { upload: [] as string[], download: [] as string[] };
  return {
    buckets: { quarantine: 'q-bucket', evidence: 'e-bucket' },
    signedUrlTtlSeconds: 300,
    signed,
    put: (ref, bytes) => void objects.set(id(ref), bytes),
    has: (ref) => objects.has(id(ref)),
    async presignUpload(ref, opts) {
      signed.upload.push(id(ref));
      return {
        url: `https://storage.example.invalid/${id(ref)}?sig=test`,
        headers: { 'content-type': opts.contentType, 'content-length': String(opts.sizeBytes) },
      };
    },
    async presignDownload(ref, opts) {
      signed.download.push(id(ref));
      return `https://storage.example.invalid/${id(ref)}?download=${encodeURIComponent(opts.fileName)}`;
    },
    async head(ref) {
      const o = objects.get(id(ref));
      return o ? { sizeBytes: o.length } : null;
    },
    async readHead(ref, bytes) {
      return (objects.get(id(ref)) ?? new Uint8Array()).slice(0, bytes);
    },
    async sha256(ref) {
      return createHash('sha256')
        .update(objects.get(id(ref)) ?? new Uint8Array())
        .digest('hex');
    },
    async copy(from, to) {
      const o = objects.get(id(from));
      if (!o) throw new Error('copy: source missing');
      objects.set(id(to), o);
    },
    async delete(ref) {
      objects.delete(id(ref));
    },
  };
}

export const sha256Hex = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export const PDF_BYTES = new TextEncoder().encode('%PDF-1.7\n% synthetic test document\n%%EOF\n');
