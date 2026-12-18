import { configureDatabase, disconnectDatabase } from '@dpdp/database/internal';
import { loadRootEnv } from '@dpdp/database/test-support';
import { afterAll, inject } from 'vitest';

loadRootEnv();
const urls = inject('dbUrls');
configureDatabase({ app: urls.app, auth: urls.auth, platform: urls.platform });

afterAll(async () => {
  await disconnectDatabase();
});
