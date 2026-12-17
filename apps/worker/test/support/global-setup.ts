import {
  loadRootEnv,
  prepareTestDatabase,
  type TestDatabaseUrls,
} from '@dpdp/database/test-support';
import { Redis } from 'ioredis';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    dbUrls: TestDatabaseUrls;
    redisUrl: string;
  }
}

/** Own database (dpdp_test_worker) and Redis db 2, so tests never touch dev data or the auth tests. */
export default async function setup(project: TestProject) {
  loadRootEnv();
  const urls = await prepareTestDatabase('dpdp_test_worker');
  const redisUrl = new URL(process.env.REDIS_URL ?? '');
  redisUrl.pathname = '/2';
  const redis = new Redis(redisUrl.toString());
  await redis.flushdb();
  await redis.quit();
  project.provide('dbUrls', urls);
  project.provide('redisUrl', redisUrl.toString());
}
