/**
 * Workspace home figures (M06). One read-only route. Any ACTIVE member may call it (the same
 * `ownData` pattern as the notification inbox); each section is then checked on its own against the
 * caller's role and the plan, exactly as the page behind it would be. A section the caller may not see,
 * or that has no data, is null with the reason named: no zero, no placeholder.
 */
import {
  dashboardControls,
  dashboardReadiness,
  dashboardTasks,
  type EvidencePort,
} from '@dpdp/compliance';
import { withTenant } from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import type { TenantRequestContext } from './context.js';
import { defineRoute, type RouteDefinition } from './http.js';
import { can, type Decision, type Resource } from './rbac.js';
import { complianceToHttp, makeScope } from './report-routes.js';

type Reason = Schemas['DashboardUnavailableReason'];

function reasonOf(decision: Decision): Reason | null {
  if (decision.allowed) return null;
  return decision.reason === 'module_not_entitled' ? 'NOT_IN_PLAN' : 'NOT_PERMITTED';
}

export function createDashboardRoute(deps: {
  evidence: EvidencePort;
  now: () => Date;
}): RouteDefinition[] {
  const dashboard = defineRoute({
    method: 'GET',
    path: '/api/v1/dashboard',
    auth: 'tenant',
    permission: { action: 'read', module: 'tenant_admin', ownData: true },
    handler: async ({ ctx }) => ({ body: await build(ctx) }),
  });

  async function build(ctx: TenantRequestContext): Promise<Schemas['Dashboard']> {
    const now = deps.now();
    const unavailable: Schemas['Dashboard']['unavailable'] = {};
    const ownerScoped = ctx.role === 'DEPARTMENT_OWNER' ? ctx.userId : null;
    const check = (section: keyof Schemas['Dashboard']['unavailable'], resource: Resource) => {
      const reason = reasonOf(can(ctx, 'read', resource));
      if (reason) unavailable[section] = reason;
      return reason === null;
    };
    const complianceObject: Resource = {
      module: 'compliance',
      ...(ownerScoped ? { ownerUserId: ownerScoped } : {}),
    };
    // Readiness is assessment-wide: not for an owner-scoped role.
    let mayReadiness = false;
    if (ownerScoped) unavailable.readiness = 'NOT_PERMITTED';
    else mayReadiness = check('readiness', { module: 'compliance' });
    const mayTasks = check('tasks', complianceObject);
    const mayControls = check('controls', complianceObject);
    const mayMembers = check('members', { module: 'tenant_admin' });
    const mayInvites = check('invitations', { module: 'tenant_admin' });
    const maySubscription = check('subscription', { module: 'tenant_admin' });

    try {
      const scope = makeScope(ctx, deps.evidence, now);
      const data = await withTenant(ctx.db, async (db) => {
        const readiness = mayReadiness ? await dashboardReadiness(db, scope) : null;
        const tasks = mayTasks ? await dashboardTasks(db, scope, ownerScoped) : null;
        const controls = mayControls ? await dashboardControls(db, scope, ownerScoped) : null;
        const members = mayMembers
          ? {
              active_count: await db.membership.count({
                where: { tenantId: ctx.tenantId, status: 'ACTIVE' },
              }),
            }
          : null;
        const invitations = mayInvites
          ? {
              pending_count: await db.invitation.count({
                where: { tenantId: ctx.tenantId, status: 'PENDING', expiresAt: { gt: now } },
              }),
            }
          : null;
        return { readiness, tasks, controls, members, invitations };
      });
      // Compliance sections with no assessment are empty, and say why.
      if (mayReadiness && !data.readiness) unavailable.readiness = 'NO_ASSESSMENT';
      if (mayControls && !data.controls) unavailable.controls = 'NO_ASSESSMENT';
      const sub = ctx.billing.subscription;
      return {
        generated_at: now.toISOString(),
        readiness: data.readiness,
        tasks: data.tasks,
        controls: data.controls,
        members: data.members,
        invitations: data.invitations,
        subscription: maySubscription
          ? {
              status: sub ? sub.status : 'NONE',
              plan_name: sub?.planName ?? null,
              trial_ends_at: sub?.trialEndsAt ? sub.trialEndsAt.toISOString() : null,
              current_period_end: sub?.currentPeriodEnd ? sub.currentPeriodEnd.toISOString() : null,
            }
          : null,
        unavailable,
      };
    } catch (error) {
      return complianceToHttp(error);
    }
  }

  return [dashboard];
}
