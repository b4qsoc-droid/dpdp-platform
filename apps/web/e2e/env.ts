/**
 * Shared settings of the end-to-end run: its own database (dpdp_test_e2e), its own Redis db (3) and a
 * port below 20000 that is not the dev server's. Nothing here touches the `dpdp` development data.
 */
import { loadRootEnv, testDatabaseUrls } from '@dpdp/database/test-support';

loadRootEnv();

export const E2E_PORT = 13100;
export const BASE_URL = `http://localhost:${E2E_PORT}`;
export const DB_NAME = 'dpdp_test_e2e';

export function redisUrl(): string {
  const url = new URL(process.env.REDIS_URL ?? '');
  url.pathname = '/3';
  return url.toString();
}

/** The environment of the web server and the worker under test. */
export function serverEnv(): Record<string, string> {
  const urls = testDatabaseUrls(DB_NAME);
  return {
    DATABASE_URL: urls.app,
    DATABASE_AUTH_URL: urls.auth,
    DATABASE_PLATFORM_URL: urls.platform,
    DATABASE_MIGRATION_URL: urls.owner,
    REDIS_URL: redisUrl(),
    APP_BASE_URL: BASE_URL,
    PUBLIC_BASE_URL: BASE_URL,
    BETTER_AUTH_URL: BASE_URL,
    WORKER_QUEUE_PREFIX: 'e2e',
    // The server under test is a production build, which refuses the local master key unless told that
    // this is a test run (a KMS adapter is pending). Rights requests and grievances encrypt personal data.
    ALLOW_LOCAL_MASTER_KEY: 'true',
    // Many sign-ins per minute from one machine are normal for a test run; the limits themselves are
    // covered by the auth package tests.
    RATE_LIMIT_AUTH_PER_MINUTE: '1000',
    REMINDER_CRON: '0 6 * * *',
  };
}
