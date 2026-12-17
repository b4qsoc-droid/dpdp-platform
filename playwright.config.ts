import { defineConfig } from '@playwright/test';

/**
 * End-to-end tests. They need the local stack described in examples/test-site/README.md
 * (infra:up, db:deploy, web-sdk build, seed:test-site, dev:test-site) and skip themselves when it is
 * not running. Set DPDP_E2E=1 to make a missing stack a failure instead (CI).
 */
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 30_000,
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],
  use: { headless: true, baseURL: 'http://localhost:4010' },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
