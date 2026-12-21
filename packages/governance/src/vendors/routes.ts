/**
 * M24 vendor routes (docs/openapi.yaml, tag governance, x-owner D3). Object routes check `can()`
 * again with the vendor's owner. Activating a vendor needs the `approve` action.
 */
import { HttpError, can, defineRoute, forbidden, type RouteDefinition } from '@dpdp/auth';
import { withTenant } from '@dpdp/database';
import { withIdempotency } from '../idempotency.js';
import { idParam, idempotencyKey, pageParams, problemResult, toHttp } from '../route-helpers.js';
import {
  VENDOR_STATUSES,
  assessmentCreateSchema,
  contractCreateSchema,
  vendorCreateSchema,
  vendorTransitionSchema,
  vendorUpdateSchema,
  type VendorStatus,
} from './schemas.js';
import {
  addAssessment,
  addContract,
  createVendor,
  getVendor,
  getVendorAccessFacts,
  listAssessments,
  listContracts,
  listVendors,
  transitionVendor,
  updateVendor,
} from './service.js';

const MODULE = 'vendors' as const;

export function createVendorRoutes(): RouteDefinition[] {
  const create = defineRoute({
    method: 'POST',
    path: '/api/v1/vendors',
    auth: 'tenant',
    permission: { action: 'create', module: MODULE },
    body: vendorCreateSchema,
    handler: async ({ ctx, body, request }) => {
      const key = idempotencyKey(request);
      try {
        const result = await withTenant(ctx.db, (db) =>
          withIdempotency(db, ctx.db, { scope: 'POST /api/v1/vendors', key, body }, async () => ({
            status: 201,
            body: await createVendor(db, ctx.db, body),
          })),
        );
        return { status: result.status, body: result.body };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const list = defineRoute({
    method: 'GET',
    path: '/api/v1/vendors',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, query }) => {
      const status = query.get('status');
      if (status !== null && !(VENDOR_STATUSES as readonly string[]).includes(status)) {
        throw new HttpError(
          400,
          'invalid_query',
          `status must be one of ${VENDOR_STATUSES.join(', ')}`,
        );
      }
      const opts = {
        ...pageParams(query),
        status: (status ?? undefined) as VendorStatus | undefined,
      };
      return { body: await withTenant(ctx.db, (db) => listVendors(db, opts)) };
    },
  });

  /** Loads the vendor's owner and runs the object-level check before `fn`. */
  const guarded = <T>(
    ctx: Parameters<typeof can>[0] & { db: Parameters<typeof withTenant>[0] },
    id: string,
    action: 'read' | 'update' | 'approve',
    fn: (db: Parameters<Parameters<typeof withTenant>[1]>[0]) => Promise<T>,
  ) =>
    withTenant(ctx.db, async (db) => {
      const facts = await getVendorAccessFacts(db, id);
      const decision = can(ctx, action, { module: MODULE, ...facts });
      if (!decision.allowed) throw forbidden(decision.reason);
      return fn(db);
    });

  const read = defineRoute({
    method: 'GET',
    path: '/api/v1/vendors/:id',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, params }) => {
      const id = idParam(params);
      try {
        return { body: await guarded(ctx, id, 'read', (db) => getVendor(db, id)) };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const update = defineRoute({
    method: 'PATCH',
    path: '/api/v1/vendors/:id',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    body: vendorUpdateSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        return {
          body: await guarded(ctx, id, 'update', (db) => updateVendor(db, ctx.db, id, body)),
        };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const transition = defineRoute({
    method: 'POST',
    path: '/api/v1/vendors/:id/transitions',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    body: vendorTransitionSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        const action = body.to_status === 'ACTIVE' ? 'approve' : 'update';
        return {
          body: await guarded(ctx, id, action, (db) =>
            transitionVendor(db, ctx.db, id, body.to_status),
          ),
        };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const addContractRoute = defineRoute({
    method: 'POST',
    path: '/api/v1/vendors/:id/contracts',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    body: contractCreateSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        const view = await guarded(ctx, id, 'update', (db) =>
          addContract(db, ctx.db, { userId: ctx.userId }, id, body),
        );
        return { status: 201, body: view };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const listContractsRoute = defineRoute({
    method: 'GET',
    path: '/api/v1/vendors/:id/contracts',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, params }) => {
      const id = idParam(params);
      try {
        return { body: { data: await guarded(ctx, id, 'read', (db) => listContracts(db, id)) } };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const addAssessmentRoute = defineRoute({
    method: 'POST',
    path: '/api/v1/vendors/:id/assessments',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    body: assessmentCreateSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        const view = await guarded(ctx, id, 'update', (db) =>
          addAssessment(db, ctx.db, { userId: ctx.userId }, id, body),
        );
        return { status: 201, body: view };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const listAssessmentsRoute = defineRoute({
    method: 'GET',
    path: '/api/v1/vendors/:id/assessments',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, params }) => {
      const id = idParam(params);
      try {
        return { body: { data: await guarded(ctx, id, 'read', (db) => listAssessments(db, id)) } };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  return [
    create,
    list,
    read,
    update,
    transition,
    addContractRoute,
    listContractsRoute,
    addAssessmentRoute,
    listAssessmentsRoute,
  ];
}
