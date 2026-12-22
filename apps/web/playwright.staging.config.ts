import { defineConfig, devices } from '@playwright/test';

/**
 * D3 gate runs against an already running STAGING stack (docs/D3-GATE-EVIDENCE.md). No web server is started and
 * no test database is prepared: the target is `STAGING_URL` (default http://localhost:3100).
 *   pnpm --filter @dpdp/web exec playwright test -c playwright.staging.config.ts
 */
export default defineConfig({
  testDir: './e2e-staging',
  testMatch: /.*\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 900_000,
  expect: { timeout: 20_000 },
  reporter: [['list']],
  use: {
    baseURL: process.env.STAGING_URL ?? 'http://localhost:3100',
    trace: 'retain-on-failure',
    actionTimeout: 30_000,
    // Signed object-store links use host.docker.internal (reachable from the containers); on the host that name
    // resolves to the LAN address, so the test browser is told to use the loopback port the override publishes.
    launchOptions: { args: ['--host-resolver-rules=MAP host.docker.internal 127.0.0.1'] },
    viewport: { width: 1280, height: 800 },
  },
  projects: [
    {
      name: 'staging',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
  ],
});
