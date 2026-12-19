import { getClient } from './clients.js';

/**
 * Readiness probe: a read-only `SELECT 1` as the application role (dpdp_app). Throws if the database
 * is unreachable, refuses the role, or does not answer within the caller's time limit. It reads no
 * table, so it works on an empty database and exposes nothing.
 */
export async function pingDatabase(): Promise<void> {
  await getClient('app').$queryRaw`SELECT 1`;
}
