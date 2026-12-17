import type { TenantDb } from '@dpdp/database';

/**
 * Called inside the workspace-provisioning transaction (POST /tenants) so that default controls,
 * once they exist, are created atomically with the tenant. Returns how many controls it created.
 */
export type SeedDefaultControls = (db: TenantDb, tenant: { id: string }) => Promise<number>;

/**
 * PLACEHOLDER hook: creates nothing and returns 0.
 *
 * Controls must come from the obligation catalogue the GRC owner approves (docs/ARCHITECTURE.md
 * section 1.3). Until that catalogue exists the catalogue tables stay empty and the platform
 * reports "no approved catalogue". Engineers do not invent controls or statutory content here.
 * The compliance module replaces this through `createAuthServer({ seedDefaultControls })`.
 */
export const seedDefaultControls: SeedDefaultControls = async () => 0;
