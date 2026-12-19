/** S3-compatible implementation of ObjectStorage (AWS SDK v3). */
import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { ObjectStorage, SignedUpload } from './types.js';

export interface StorageConfig {
  endpoint: string | undefined;
  region: string;
  forcePathStyle: boolean;
  accessKeyId: string;
  secretAccessKey: string;
  buckets: { quarantine: string; evidence: string; reports: string };
  signedUrlTtlSeconds: number;
}

/** Reads the S3_* variables from .env (docs/ARCHITECTURE.md section 5.5). Names only in errors. */
export function loadStorageConfig(
  env: Record<string, string | undefined> = process.env,
): StorageConfig {
  const need = (name: string): string => {
    const v = env[name];
    if (!v) throw new Error(`${name} is not set`);
    return v;
  };
  const ttl = Number(env.S3_SIGNED_URL_TTL_SECONDS ?? '300');
  if (!Number.isInteger(ttl) || ttl < 30 || ttl > 900) {
    throw new Error('S3_SIGNED_URL_TTL_SECONDS must be an integer from 30 to 900');
  }
  return {
    endpoint: env.S3_ENDPOINT || undefined,
    region: need('S3_REGION'),
    forcePathStyle: env.S3_FORCE_PATH_STYLE === 'true',
    accessKeyId: need('S3_ACCESS_KEY_ID'),
    secretAccessKey: need('S3_SECRET_ACCESS_KEY'),
    buckets: {
      quarantine: need('S3_BUCKET_QUARANTINE'),
      evidence: need('S3_BUCKET_EVIDENCE'),
      reports: need('S3_BUCKET_REPORTS'),
    },
    signedUrlTtlSeconds: ttl,
  };
}

const isNotFound = (error: unknown): boolean => {
  const meta = (error as { $metadata?: { httpStatusCode?: number } }).$metadata;
  return meta?.httpStatusCode === 404 || (error as { name?: string }).name === 'NoSuchKey';
};

export function createS3Storage(config: StorageConfig): ObjectStorage {
  const client = new S3Client({
    region: config.region,
    ...(config.endpoint ? { endpoint: config.endpoint } : {}),
    forcePathStyle: config.forcePathStyle,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    // Keep the signed request exactly what we sign: no optional checksum headers.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });

  return {
    buckets: config.buckets,
    signedUrlTtlSeconds: config.signedUrlTtlSeconds,

    async put(ref, body, opts) {
      await client.send(
        new PutObjectCommand({
          Bucket: ref.bucket,
          Key: ref.key,
          Body: body,
          ContentType: opts.contentType,
          ContentLength: body.byteLength,
          // The object is private and never served inline.
          ContentDisposition: 'attachment',
        }),
      );
    },

    async presignUpload(ref, opts): Promise<SignedUpload> {
      const url = await getSignedUrl(
        client,
        new PutObjectCommand({
          Bucket: ref.bucket,
          Key: ref.key,
          ContentType: opts.contentType,
          ContentLength: opts.sizeBytes,
        }),
        {
          expiresIn: config.signedUrlTtlSeconds,
          signableHeaders: new Set(['content-type', 'content-length']),
        },
      );
      return {
        url,
        headers: { 'content-type': opts.contentType, 'content-length': String(opts.sizeBytes) },
      };
    },

    presignDownload(ref, opts) {
      const safe = opts.fileName.replace(/["\\\r\n]/g, '_');
      return getSignedUrl(
        client,
        new GetObjectCommand({
          Bucket: ref.bucket,
          Key: ref.key,
          ResponseContentDisposition: `attachment; filename="${safe}"`,
        }),
        { expiresIn: config.signedUrlTtlSeconds },
      );
    },

    async ping() {
      for (const Bucket of new Set(Object.values(config.buckets))) {
        await client.send(new HeadBucketCommand({ Bucket }));
      }
    },

    async head(ref) {
      try {
        const out = await client.send(new HeadObjectCommand({ Bucket: ref.bucket, Key: ref.key }));
        return { sizeBytes: Number(out.ContentLength ?? 0) };
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },

    async readHead(ref, bytes) {
      const out = await client.send(
        new GetObjectCommand({ Bucket: ref.bucket, Key: ref.key, Range: `bytes=0-${bytes - 1}` }),
      );
      return out.Body ? await out.Body.transformToByteArray() : new Uint8Array();
    },

    async openStream(ref) {
      try {
        const out = await client.send(new GetObjectCommand({ Bucket: ref.bucket, Key: ref.key }));
        if (!out.Body) return null;
        return { stream: out.Body as Readable, sizeBytes: Number(out.ContentLength ?? 0) };
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },

    async sha256(ref) {
      const out = await client.send(new GetObjectCommand({ Bucket: ref.bucket, Key: ref.key }));
      const hash = createHash('sha256');
      for await (const chunk of out.Body as Readable) hash.update(chunk as Buffer);
      return hash.digest('hex');
    },

    async copy(from, to) {
      await client.send(
        new CopyObjectCommand({
          Bucket: to.bucket,
          Key: to.key,
          CopySource: `${from.bucket}/${from.key.split('/').map(encodeURIComponent).join('/')}`,
        }),
      );
    },

    async delete(ref) {
      await client.send(new DeleteObjectCommand({ Bucket: ref.bucket, Key: ref.key }));
    },
  };
}
