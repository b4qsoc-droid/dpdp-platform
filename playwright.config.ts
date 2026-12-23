import { defineConfig } from '@playwright/test';

/**
 * SDK end-to-end tests on the synthetic test site. `pnpm e2e:sdk` (part of `pnpm e2e`, so CI runs it)
 * builds the SDK, seeds the site (examples/test-site/README.md) and runs this config with DPDP_E2E=1;
 * the webServers below start the web app (it serves the SDK at /sdk/v1/sdk.js, so the build must exist) and
 * the test site with its API (already running ones are reused outside CI).
 * Run bare (`pnpm test:e2e`), a missing stack skips the tests; DPDP_E2E=1 makes it a failure.
 */
// TEST_SITE_PORT (default 4010) moves the test site when another project holds the port.
const SITE_PORT = Number(process.env.TEST_SITE_PORT ?? 4010);

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 30_000,
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],
  use: { headless: true, baseURL: `http://localhost:${SITE_PORT}` },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer: [
    {
      command: 'pnpm --filter @dpdp/web exec next start --port 4012',
      url: 'http://localhost:4012/sdk/v1/sdk.js',
      timeout: 120_000,
      reuseExistingServer: !process.env.CI,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      command: 'pnpm --filter @dpdp/consent run dev:test-site',
      url: `http://localhost:${SITE_PORT}/`,
      timeout: 120_000,
      reuseExistingServer: !process.env.CI,
      stdout: 'ignore',
      stderr: 'pipe',
    },
  ],
});
