import { defineConfig, devices } from '@playwright/test';
import { BASE_URL, E2E_PORT, serverEnv } from './e2e/env';

/**
 * End-to-end tests against a production build (`next build` + `next start`) with the real API,
 * Postgres, Redis, Mailpit and the worker. Synthetic @example.test identities only.
 *   pnpm --filter @dpdp/web e2e              all tests
 *   pnpm --filter @dpdp/web e2e:screenshots  the same flows, saving docs/screenshots/*.png
 */
export default defineConfig({
  testDir: './e2e',
  testMatch: /.*\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  globalSetup: './e2e/global-setup.ts',
  use: {
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
    viewport: { width: 1280, height: 800 },
  },
  projects: [
    { name: 'e2e', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } } },
    {
      name: 'screenshots',
      testMatch:
        /(onboarding|admin|compliance|reports|governance|governance-p1|consent-privacy)\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
  ],
  webServer: {
    command: `pnpm --filter @dpdp/web-sdk run build && pnpm exec next build --webpack && pnpm exec next start --port ${E2E_PORT}`,
    url: `${BASE_URL}/sign-in`,
    timeout: 240_000,
    reuseExistingServer: false,
    env: { ...serverEnv(), NODE_ENV: 'production' } as Record<string, string>,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
