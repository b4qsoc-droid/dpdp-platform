/**
 * Test-only helpers: create a throwaway database, apply all migrations as the owner role,
 * and derive role connection strings pointing at it. Never used by application code.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import pg from 'pg';

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(packageDir, '../..');

export function loadRootEnv(): void {
  loadEnv({ path: path.join(repoRoot, '.env'), quiet: true });
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set (run scripts/setup-env.ps1)`);
  return value;
}

function withDatabase(url: string, dbName: string): string {
  const u = new URL(url);
  u.pathname = `/${dbName}`;
  return u.toString();
}

export interface TestDatabaseUrls {
  owner: string;
  app: string;
  auth: string;
  platform: string;
}

export function testDatabaseUrls(dbName: string): TestDatabaseUrls {
  if (!/^dpdp_test_[a-z0-9_]+$/.test(dbName))
    throw new Error('test database names must start with dpdp_test_');
  return {
    owner: withDatabase(requireEnv('DATABASE_MIGRATION_URL'), dbName),
    app: withDatabase(requireEnv('DATABASE_URL'), dbName),
    auth: withDatabase(requireEnv('DATABASE_AUTH_URL'), dbName),
    platform: withDatabase(requireEnv('DATABASE_PLATFORM_URL'), dbName),
  };
}

/** Drops and recreates `dbName`, then runs `prisma migrate deploy` against it. */
export async function prepareTestDatabase(dbName: string): Promise<TestDatabaseUrls> {
  const urls = testDatabaseUrls(dbName);
  const admin = new pg.Client({ connectionString: requireEnv('DATABASE_MIGRATION_URL') });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${dbName}`);
  } finally {
    await admin.end();
  }
  const prismaCli = path.join(packageDir, 'node_modules', 'prisma', 'build', 'index.js');
  const result = spawnSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
    cwd: packageDir,
    env: { ...process.env, DATABASE_MIGRATION_URL: urls.owner },
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(
      `prisma migrate deploy failed for ${dbName}:\n${result.stdout}\n${result.stderr}`,
    );
  }
  return urls;
}
