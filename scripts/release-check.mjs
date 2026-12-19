#!/usr/bin/env node
/**
 * Release gate: everything that must pass before a build is cut for staging.
 *
 *   pnpm release:check                 all steps, stops at the first failure
 *   pnpm release:check --keep-going    run every step, report all failures at the end
 *   pnpm release:check --skip-images   everything except the three image builds (no Docker needed)
 *   pnpm release:images                only build the images (web, worker, migrator)
 *
 * Needs the local infrastructure for the database steps (pnpm infra:up, pnpm db:deploy).
 * Exit code 0 only when every step passed. Nothing here is optional or can be switched off by
 * configuration: a step that does not apply is not in the list.
 */
import { spawn } from 'node:child_process';
import console from 'node:console';
import process from 'node:process';

const args = new Set(process.argv.slice(2));
const keepGoing = args.has('--keep-going');
const imagesOnly = args.has('--images-only');
const skipImages = args.has('--skip-images');
const tag = process.env.RELEASE_IMAGE_TAG ?? 'local';

const pnpm = (name, ...a) => ({ name, cmd: 'pnpm', args: a });
const image = (name, file) => ({
  name: `build image: ${name}`,
  cmd: 'docker',
  args: ['build', '-f', file, '-t', `dpdp-${name}:${tag}`, '.'],
});

const checks = [
  pnpm('lint', 'lint'),
  pnpm('typecheck', 'typecheck'),
  pnpm('format:check', 'format:check'),
  pnpm('test', 'test'),
  pnpm('db:drift', 'db:drift'),
  pnpm('db:verify-security', 'db:verify-security'),
  pnpm('audit (high and critical)', 'audit', '--audit-level', 'high'),
];
const images = [
  image('web', 'apps/web/Dockerfile'),
  image('worker', 'apps/worker/Dockerfile'),
  image('migrate', 'packages/database/Dockerfile'),
];
const steps = imagesOnly ? images : skipImages ? checks : [...checks, ...images];

function run(step) {
  return new Promise((resolve) => {
    const started = Date.now();
    console.log(`\n=== ${step.name}: ${step.cmd} ${step.args.join(' ')}`);
    const child = spawn(step.cmd, step.args, {
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
    child.on('error', (error) => {
      console.error(`could not start ${step.cmd}: ${error.message}`);
      resolve({ step, ok: false, seconds: 0 });
    });
    child.on('close', (code) =>
      resolve({ step, ok: code === 0, seconds: Math.round((Date.now() - started) / 1000) }),
    );
  });
}

const results = [];
for (const step of steps) {
  const result = await run(step);
  results.push(result);
  if (!result.ok && !keepGoing) break;
}

console.log('\nRelease check summary');
for (const { step, ok, seconds } of results) {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${step.name} (${seconds}s)`);
}
const notRun = steps.slice(results.length);
for (const step of notRun) console.log(`  SKIP  ${step.name} (an earlier step failed)`);
const failed = results.filter((r) => !r.ok).length;
console.log(
  failed === 0 && notRun.length === 0 ? '\nRELEASE CHECK PASSED' : '\nRELEASE CHECK FAILED',
);
process.exit(failed === 0 && notRun.length === 0 ? 0 : 1);
