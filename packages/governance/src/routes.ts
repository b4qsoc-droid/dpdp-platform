/** Route definitions for apps/web to mount. Kept off the main entry so services stay light. */
import type { RouteDefinition } from '@dpdp/auth';
import { createAuditRoutes } from './audits/routes.js';
import { createBreachRoutes } from './breach/routes.js';
import { createClassificationRoutes } from './classification/routes.js';
import { createDataFlowRoutes } from './dataflows/routes.js';
import { createErasureRoutes } from './erasure/routes.js';
import { createEvidenceRoutes, type EvidenceRouteDeps } from './evidence/routes.js';
import { createInventoryRoutes } from './inventory/routes.js';
import { createRetentionRoutes } from './retention/routes.js';
import { createRiskRoutes } from './risk/routes.js';
import { createVendorRoutes } from './vendors/routes.js';
import { createRopaRoutes } from './ropa/routes.js';

export {
  createAuditRoutes,
  createBreachRoutes,
  createClassificationRoutes,
  createDataFlowRoutes,
  createErasureRoutes,
  createEvidenceRoutes,
  createInventoryRoutes,
  createRetentionRoutes,
  createRiskRoutes,
  createRopaRoutes,
  createVendorRoutes,
};
export type { EvidenceRouteDeps };

/** Every governance route implemented so far. The app supplies the object storage. */
export function createGovernanceRoutes(deps: EvidenceRouteDeps): RouteDefinition[] {
  return [
    ...createInventoryRoutes(),
    ...createClassificationRoutes(),
    ...createRopaRoutes(),
    ...createRetentionRoutes(),
    ...createVendorRoutes(),
    ...createRiskRoutes(),
    ...createErasureRoutes(),
    ...createBreachRoutes(),
    ...createAuditRoutes(),
    ...createDataFlowRoutes(),
    ...createEvidenceRoutes(deps),
  ];
}
