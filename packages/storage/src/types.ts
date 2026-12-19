/**
 * Object storage port. Callers depend on this interface; s3.ts implements it for any S3-compatible
 * service (RustFS locally, a managed India-region S3 service in production) and memory.ts is the fake
 * for tests. Buckets are private: access is by short-lived signed URL only, issued after an
 * authorisation check. Object keys are always `t/{tenantId}/...` and never built from user input.
 *
 * The method names and shapes of `presignUpload`, `presignDownload`, `head`, `readHead`, `sha256`,
 * `copy` and `delete` match what D3's governance package expects (`ObjectStorage` there), so one
 * instance can be handed to both.
 */
import type { Readable } from 'node:stream';

export interface ObjectRef {
  bucket: string;
  key: string;
}

export interface SignedUpload {
  url: string;
  /** Headers the client must send unchanged: they are part of the signature. */
  headers: Record<string, string>;
}

export interface ObjectStorage {
  readonly buckets: {
    /** Fresh uploads wait here until a malware scan reports CLEAN. */
    readonly quarantine: string;
    /** Scanned client evidence and documents. */
    readonly evidence: string;
    /** Generated reports and exports (M34). */
    readonly reports: string;
  };
  readonly signedUrlTtlSeconds: number;
  /** Stores an object (reports). Overwrites nothing silently: the key is unique per report. */
  put(ref: ObjectRef, body: Uint8Array, opts: { contentType: string }): Promise<void>;
  /** Pre-signed PUT. Size and content type are signed, so the upload cannot differ. */
  presignUpload(
    ref: ObjectRef,
    opts: { contentType: string; sizeBytes: number },
  ): Promise<SignedUpload>;
  /** Pre-signed GET that downloads as an attachment named `fileName`. Valid for signedUrlTtlSeconds. */
  presignDownload(ref: ObjectRef, opts: { fileName: string }): Promise<string>;
  /** Size of the stored object, or null if it does not exist. */
  head(ref: ObjectRef): Promise<{ sizeBytes: number } | null>;
  /** First `bytes` bytes (for content-type detection). */
  readHead(ref: ObjectRef, bytes: number): Promise<Uint8Array>;
  /** The whole object as a stream (the malware scanner reads uploads this way). Null if missing. */
  openStream(ref: ObjectRef): Promise<{ stream: Readable; sizeBytes: number } | null>;
  /** SHA-256 (lower-case hex) of the whole object, computed by streaming it. */
  sha256(ref: ObjectRef): Promise<string>;
  copy(from: ObjectRef, to: ObjectRef): Promise<void>;
  /** Deleting a missing object is not an error. */
  delete(ref: ObjectRef): Promise<void>;
  /**
   * Readiness probe: a read-only HEAD on each of the three buckets. Throws if the store is unreachable,
   * refuses the credentials or a bucket is missing. Reads and writes no object.
   */
  ping(): Promise<void>;
}
