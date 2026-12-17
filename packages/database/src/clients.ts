/**
 * Role-bound Prisma clients. INTERNAL: never re-exported from the public entry point.
 *
 * - app      (DATABASE_URL, role dpdp_app): tenant workloads, always under RLS context.
 * - auth     (DATABASE_AUTH_URL, role dpdp_auth): Better Auth identity tables only.
 * - platform (DATABASE_PLATFORM_URL, role dpdp_platform): Super Admin console, no tenant business data.
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.js';

export type DatabaseRole = 'app' | 'auth' | 'platform';

const ENV_VARS: Record<DatabaseRole, string> = {
  app: 'DATABASE_URL',
  auth: 'DATABASE_AUTH_URL',
  platform: 'DATABASE_PLATFORM_URL',
};

const clients = new Map<DatabaseRole, PrismaClient>();
let overrides: Partial<Record<DatabaseRole, string>> = {};

/**
 * Overrides connection strings (tests use a separate database). Must run before the first query.
 */
export function configureDatabase(urls: Partial<Record<DatabaseRole, string>>): void {
  if (clients.size > 0) {
    throw new Error('configureDatabase must be called before any client is created');
  }
  overrides = { ...urls };
}

export function getClient(role: DatabaseRole): PrismaClient {
  const existing = clients.get(role);
  if (existing) return existing;
  const connectionString = overrides[role] ?? process.env[ENV_VARS[role]];
  if (!connectionString) {
    throw new Error(`${ENV_VARS[role]} is not set`);
  }
  const client = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  clients.set(role, client);
  return client;
}

export async function disconnectDatabase(): Promise<void> {
  const all = [...clients.values()];
  clients.clear();
  await Promise.all(all.map((c) => c.$disconnect()));
}
