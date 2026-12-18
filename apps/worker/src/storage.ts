import { createS3Storage, loadStorageConfig, type ObjectStorage } from '@dpdp/storage';
import type { WorkerEnv } from './env.js';

/** The S3 variables the worker was given, in the shape loadStorageConfig reads. Names only in errors. */
export function storageFromEnv(env: WorkerEnv): ObjectStorage {
  return createS3Storage(
    loadStorageConfig({
      S3_ENDPOINT: env.S3_ENDPOINT,
      S3_REGION: env.S3_REGION,
      S3_FORCE_PATH_STYLE: env.S3_FORCE_PATH_STYLE,
      S3_ACCESS_KEY_ID: env.S3_ACCESS_KEY_ID,
      S3_SECRET_ACCESS_KEY: env.S3_SECRET_ACCESS_KEY,
      S3_BUCKET_EVIDENCE: env.S3_BUCKET_EVIDENCE,
      S3_BUCKET_QUARANTINE: env.S3_BUCKET_QUARANTINE,
      S3_BUCKET_REPORTS: env.S3_BUCKET_REPORTS,
      S3_SIGNED_URL_TTL_SECONDS: env.S3_SIGNED_URL_TTL_SECONDS,
    }),
  );
}
