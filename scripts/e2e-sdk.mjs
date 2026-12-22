#!/usr/bin/env node
/**
 * SDK end-to-end test (tests/e2e/sdk.spec.ts) on the synthetic test site, the same steps as
 * examples/test-site/README.md: build the web app (which builds the browser SDK and serves it at /sdk/v1/sdk.js), seed the synthetic site into the LOCAL
 * development database, then run Playwright, whose webServer starts `dev:test-site`.
 * DPDP_E2E=1 turns a missing stack into a failure instead of a skip. Part of `pnpm e2e` (CI runs it).
 */
import { spawnSync } from 'node:child_process';
import process from 'node:process';

const run = (cmd, args, env = {}) => {
  const r = spawnSync(cmd, args, {
    stdio: 'inherit',
    shell: true,
    env: { ...process.env, ...env },
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

run('pnpm', ['--filter', '@dpdp/web', 'run', 'build']);
run('pnpm', ['--filter', '@dpdp/consent', 'run', 'seed:test-site']);
run('pnpm', ['exec', 'playwright', 'test'], { DPDP_E2E: '1' });
