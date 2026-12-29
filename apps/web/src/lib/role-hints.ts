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

/**
 * Menu links and Home links a department owner would only meet as "You do not have access": the
 * compliance lists refuse an unscoped read (as the governance lists above), and reports and the
 * settings pages (team, languages, plan, support access) need grants the role does not hold. Presentation
 * only, and only for this role: what the API allows is unchanged, and other roles see the same menu as
 * before.
 */
export function departmentOwnerCanOpen(role: Membership['role']): boolean {
  return role !== 'DEPARTMENT_OWNER';
}
