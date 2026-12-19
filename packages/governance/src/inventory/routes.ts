/**
 * M17 data inventory routes (docs/openapi.yaml, tag governance, x-owner D3).
 *
 * Authorisation (deny by default): the router checks `can(ctx, action, { module })` from the
 * route's declared permission, then each object route checks `can(ctx, action, resource)` again
 * with the entry's owner and department. Module key `ropa` is reused for inventory until D1
 * decides on a dedicated key (docs/proposals/D3-case-engine-schema.md §3.4).
 * The tenant comes from the session via ctx.db, never from the request.
 */
import { HttpError, can, defineRoute, forbidden, type RouteDefinition } from '@dpdp/auth';
import { withTenant } from '@dpdp/database';
import { withIdempotency } from '../idempotency.js';
import {
  idParam,
  idempotencyKey,
  pageParams as basePage,
  problemResult,
  toHttp,
} from '../route-helpers.js';
import { dataAssetCreateSchema, dataAssetImportSchema, dataAssetUpdateSchema } from './schemas.js';
import {
  createDataAsset,
  getDataAsset,
  getDataAssetAccessFacts,
  importDataAssets,
  listDataAssets,
  updateDataAsset,
} from './service.js';

const MODULE = 'inventory' as const;

export function createInventoryRoutes(): RouteDefinition[] {
  const create = defineRoute({
    method: 'POST',
    path: '/api/v1/data-assets',
    auth: 'tenant',
    permission: { action: 'create', module: MODULE },
    body: dataAssetCreateSchema,
    handler: async ({ ctx, body, request }) => {
      const key = idempotencyKey(request);
      try {
        const result = await withTenant(ctx.db, (db) =>
          withIdempotency(
            db,
            ctx.db,
            { scope: 'POST /api/v1/data-assets', key, body },
            async () => ({
              status: 201,
              body: await createDataAsset(db, ctx.db, { userId: ctx.userId }, body),
            }),
          ),
        );
        return { status: result.status, body: result.body };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const list = defineRoute({
    method: 'GET',
    path: '/api/v1/data-assets',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, query }) => {
      const page = listParams(query);
      const body = await withTenant(ctx.db, (db) => listDataAssets(db, page));
      return { body };
    },
  });

  const read = defineRoute({
    method: 'GET',
    path: '/api/v1/data-assets/:id',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, params }) => {
      const id = idParam(params);
      try {
        const body = await withTenant(ctx.db, async (db) => {
          const facts = await getDataAssetAccessFacts(db, id);
          const decision = can(ctx, 'read', { module: MODULE, ...facts });
          if (!decision.allowed) throw forbidden(decision.reason);
          return getDataAsset(db, id);
        });
        return { body };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const update = defineRoute({
    method: 'PATCH',
    path: '/api/v1/data-assets/:id',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    body: dataAssetUpdateSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        const view = await withTenant(ctx.db, async (db) => {
          const facts = await getDataAssetAccessFacts(db, id);
          const decision = can(ctx, 'update', {
            module: MODULE,
            ownerUserId: facts.ownerUserId,
            departmentId: facts.departmentId,
          });
          if (!decision.allowed) throw forbidden(decision.reason);
          return updateDataAsset(db, ctx.db, { userId: ctx.userId }, id, body);
        });
        return { body: view };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const importCsv = defineRoute({
    method: 'POST',
    path: '/api/v1/data-assets/import',
    auth: 'tenant',
    permission: { action: 'create', module: MODULE },
    body: dataAssetImportSchema,
    handler: async ({ ctx, body, request }) => {
      const key = idempotencyKey(request);
      try {
        const result = await withTenant(ctx.db, (db) =>
          withIdempotency(
            db,
            ctx.db,
            { scope: 'POST /api/v1/data-assets/import', key, body },
            async () => ({
              status: 201,
              body: await importDataAssets(db, ctx.db, { userId: ctx.userId }, body.csv),
            }),
          ),
        );
        return { status: result.status, body: result.body };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  return [create, list, importCsv, read, update];
}

/** Paging plus the optional status filter. */
function listParams(query: URLSearchParams) {
  const page = basePage(query);
  const status = query.get('status');
  if (status !== null && status !== 'ACTIVE' && status !== 'RETIRED') {
    throw new HttpError(400, 'invalid_query', 'status must be ACTIVE or RETIRED');
  }
  return { ...page, status: status ?? undefined } as const;
}
