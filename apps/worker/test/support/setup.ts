import { disconnectDatabase } from '@dpdp/database';
import { loadRootEnv } from '@dpdp/database/test-support';
import { afterAll, inject } from 'vitest';

// The database clients read their URLs from the environment when first used. Point them at the
// test database before any test file runs.
loadRootEnv();
const urls = inject('dbUrls');
process.env.DATABASE_URL = urls.app;
process.env.DATABASE_AUTH_URL = urls.auth;
process.env.DATABASE_PLATFORM_URL = urls.platform;

afterAll(async () => {
  await disconnectDatabase();
});
