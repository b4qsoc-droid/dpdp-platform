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
