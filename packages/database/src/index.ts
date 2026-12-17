/**
 * @dpdp/database: shared Prisma client and types.
 *
 * Step 6 adds the tenant-context helpers. Until then:
 * - never query tenant tables without setting app.tenant_id in the same transaction
 *   (row-level security returns zero rows otherwise);
 * - use DATABASE_URL (dpdp_app) for tenant workloads, DATABASE_AUTH_URL for the auth
 *   library, and DATABASE_PLATFORM_URL for the Super Admin console only.
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.js';

export * from './generated/prisma/client.js';

/** Creates a Prisma client bound to one database role's connection string. */
export function createPrismaClient(connectionString: string): PrismaClient {
  if (!connectionString) {
    throw new Error('createPrismaClient: connectionString is required');
  }
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}
