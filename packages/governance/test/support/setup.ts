import { loadRootEnv } from '@dpdp/database/test-support';
import { inject } from 'vitest';

// The database package reads DATABASE_URL on first use. Point it at the throwaway database
// before any query runs (the internal configureDatabase hook is not available to this package).
loadRootEnv();
const urls = inject('dbUrls');
process.env.DATABASE_URL = urls.app;
process.env.DATABASE_AUTH_URL = urls.auth;
process.env.DATABASE_PLATFORM_URL = urls.platform;
