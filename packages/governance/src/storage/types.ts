/**
 * Object storage port. The evidence code depends on this interface; storage/s3.ts implements it
 * for any S3-compatible service (RustFS locally, managed S3 in production) and tests use an
 * in-memory fake. Buckets are private. Access is by short-lived signed URL only.
 */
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
  readonly buckets: { readonly quarantine: string; readonly evidence: string };
  readonly signedUrlTtlSeconds: number;
  /** Pre-signed PUT. Size and content type are signed, so the upload cannot differ. */
  presignUpload(
    ref: ObjectRef,
    opts: { contentType: string; sizeBytes: number },
  ): Promise<SignedUpload>;
  /** Pre-signed GET with a download file name. */
  presignDownload(ref: ObjectRef, opts: { fileName: string }): Promise<string>;
  /** Size of the stored object, or null if it does not exist. */
  head(ref: ObjectRef): Promise<{ sizeBytes: number } | null>;
  /** First `bytes` bytes (for content-type detection). */
  readHead(ref: ObjectRef, bytes: number): Promise<Uint8Array>;
  /** SHA-256 (lower-case hex) of the whole object, computed by streaming it. */
  sha256(ref: ObjectRef): Promise<string>;
  copy(from: ObjectRef, to: ObjectRef): Promise<void>;
  delete(ref: ObjectRef): Promise<void>;
}
