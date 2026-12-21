import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: { alias: { '@': path.join(here, 'src') } },
  test: {
    include: ['test/**/*.test.{ts,tsx}'],
    environment: 'node',
    // The release gates (test/release-gates) run the composed server against the real database,
    // Redis and Mailpit: own database (dpdp_test_web) and Redis db 5, files one after the other.
    globalSetup: ['./test/release-gates/support/global-setup.ts'],
    setupFiles: ['./test/release-gates/support/setup.ts'],
    env: { LOG_LEVEL: 'warn' },
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
