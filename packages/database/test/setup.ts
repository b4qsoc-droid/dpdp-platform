import { afterAll, inject } from 'vitest';
import { configureDatabase, disconnectDatabase } from '../src/internal.js';

const urls = inject('dbUrls');
configureDatabase({ app: urls.app, auth: urls.auth, platform: urls.platform });

afterAll(async () => {
  await disconnectDatabase();
});
