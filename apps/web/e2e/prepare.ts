/**
 * Prepares the end-to-end database: drops and recreates dpdp_test_e2e, applies every migration and
 * seeds the placeholder plans and agreements (the same `pnpm db:seed` a developer runs). Also clears
 * Redis db 3. Run before `playwright test` (the `pnpm e2e` script does).
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareTestDatabase } from '@dpdp/database/test-support';
import { Redis } from 'ioredis';
import { DB_NAME, redisUrl } from './env';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const urls = await prepareTestDatabase(DB_NAME);
const seed = spawnSync('pnpm', ['--filter', '@dpdp/database', 'run', 'db:seed'], {
  cwd: repoRoot,
  env: { ...process.env, DATABASE_PLATFORM_URL: urls.platform, NODE_ENV: 'development' },
  encoding: 'utf8',
  shell: true,
});
if (seed.status !== 0) {
  throw new Error(`db:seed failed for ${DB_NAME}:\n${seed.stdout}\n${seed.stderr}`);
}
const redis = new Redis(redisUrl());
await redis.flushdb();
await redis.quit();
console.log(`e2e database ${DB_NAME} ready`);
