/**
 * M21 data mapping routes (docs/openapi.yaml, tag governance, x-owner D3). Module key `ropa` is
 * reused. A flow has no owner of its own, so object-level checks use its source system's owner
 * and department.
 */
import { HttpError, can, defineRoute, forbidden, type RouteDefinition } from '@dpdp/auth';
import { isUuid, withTenant } from '@dpdp/database';
import { withIdempotency } from '../idempotency.js';
import { idParam, idempotencyKey, pageParams, problemResult, toHttp } from '../route-helpers.js';
import { dataFlowCreateSchema, dataFlowUpdateSchema } from './schemas.js';
import {
  createDataFlow,
  deleteDataFlow,
  exportDataFlowsCsv,
  getDataFlow,
  getDataFlowAccessFacts,
  listDataFlows,
  updateDataFlow,
} from './service.js';

const MODULE = 'ropa' as const;

type Ctx = Parameters<typeof can>[0] & { db: Parameters<typeof withTenant>[0] };

function guarded<T>(
  ctx: Ctx,
  id: string,
  action: 'read' | 'update' | 'delete',
  fn: (db: Parameters<Parameters<typeof withTenant>[1]>[0]) => Promise<T>,
) {
  return withTenant(ctx.db, async (db) => {
    const facts = await getDataFlowAccessFacts(db, id);
    const decision = can(ctx, action, { module: MODULE, ...facts });
    if (!decision.allowed) throw forbidden(decision.reason);
    return fn(db);
  });
}

export function createDataFlowRoutes(): RouteDefinition[] {
  const create = defineRoute({
    method: 'POST',
    path: '/api/v1/data-flows',
    auth: 'tenant',
    permission: { action: 'create', module: MODULE },
    body: dataFlowCreateSchema,
    handler: async ({ ctx, body, request }) => {
      const key = idempotencyKey(request);
      try {
        const result = await withTenant(ctx.db, (db) =>
          withIdempotency(
            db,
            ctx.db,
            { scope: 'POST /api/v1/data-flows', key, body },
            async () => ({
              status: 201,
              body: await createDataFlow(db, ctx.db, body),
            }),
          ),
        );
        return { status: result.status, body: result.body };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const list = defineRoute({
    method: 'GET',
    path: '/api/v1/data-flows',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, query }) => {
      const assetId = query.get('asset_id');
      const recipientId = query.get('recipient_id');
      const cross = query.get('cross_border');
      if (
        (assetId !== null && !isUuid(assetId)) ||
        (recipientId !== null && !isUuid(recipientId))
      ) {
        throw new HttpError(400, 'invalid_query', 'asset_id and recipient_id must be UUIDs');
      }
      if (cross !== null && cross !== 'true' && cross !== 'false') {
        throw new HttpError(400, 'invalid_query', 'cross_border must be true or false');
      }
      const opts = {
        ...pageParams(query),
        assetId: assetId ?? undefined,
        recipientId: recipientId ?? undefined,
        crossBorder: cross === null ? undefined : cross === 'true',
      };
      return { body: await withTenant(ctx.db, (db) => listDataFlows(db, opts)) };
    },
  });

  // Registered before /:id so "export" is never read as an id.
  const exportCsv = defineRoute({
    method: 'GET',
    path: '/api/v1/data-flows/export',
    auth: 'tenant',
    permission: { action: 'export', module: MODULE },
    handler: async ({ ctx }) => {
      try {
        return { body: await withTenant(ctx.db, (db) => exportDataFlowsCsv(db, ctx.db)) };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const read = defineRoute({
    method: 'GET',
    path: '/api/v1/data-flows/:id',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, params }) => {
      const id = idParam(params);
      try {
        return { body: await guarded(ctx, id, 'read', (db) => getDataFlow(db, id)) };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const update = defineRoute({
    method: 'PATCH',
    path: '/api/v1/data-flows/:id',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    body: dataFlowUpdateSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        return {
          body: await guarded(ctx, id, 'update', (db) => updateDataFlow(db, ctx.db, id, body)),
        };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const remove = defineRoute({
    method: 'DELETE',
    path: '/api/v1/data-flows/:id',
    auth: 'tenant',
    permission: { action: 'delete', module: MODULE },
    handler: async ({ ctx, params }) => {
      const id = idParam(params);
      try {
        await guarded(ctx, id, 'delete', (db) => deleteDataFlow(db, ctx.db, id));
        return { body: { deleted: true } };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  return [create, list, exportCsv, read, update, remove];
}
