import 'server-only';
import { ROLE_GRANTS, type Action, type ModuleKey } from '@dpdp/auth';
import type { Membership } from './session';

/**
 * Presentation only: whether to SHOW a control to this role, using the same grant table the API
 * enforces. It never grants anything. Every request is still authorised by the API (a hidden form
 * that is posted anyway is answered with 403), which the end-to-end tests exercise.
 */
export function roleMay(role: Membership['role'], action: Action, module: ModuleKey): boolean {
  return ROLE_GRANTS[role][module]?.includes(action) ?? false;
}

/**
 * Whether the governance registers (inventory, RoPA, evidence) are readable at all for this role.
 * A department owner holds read grants on them, but the router refuses a list read that carries no
 * owner or department filter (`out_of_scope`), and the governance lists have none yet: so for that
 * role the pages would only say "no access". Hide them instead of offering a dead end.
 */
export function governanceReadable(role: Membership['role']): boolean {
  return (
    role !== 'DEPARTMENT_OWNER' &&
    (roleMay(role, 'read', 'ropa') ||
      roleMay(role, 'read', 'inventory') ||
      roleMay(role, 'read', 'evidence'))
  );
}
