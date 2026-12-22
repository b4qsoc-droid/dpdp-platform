/**
 * M11: cookie categories and trackers. A non-essential category is controlled by a CONSENT purpose;
 * only trackers configured here are ever blocked by the web SDK. CLIENT_ADMIN and PRIVACY_OFFICER
 * (the roles with `consent` create/update); consultants and auditors are refused by RBAC.
 */
import { HttpError, defineRoute, notFound, parsePage, toPage } from '@dpdp/auth';
import { withTenant, writeAuditEvent, type TenantDb } from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import { z } from 'zod';
import { validateTrackerPattern } from './tracker-pattern.js';
import { conflictOnUnique, iso, requireId } from './util.js';

export const MAX_CATEGORIES_PER_APPLICATION = 50;
export const MAX_TRACKERS_PER_CATEGORY = 200;

const READ = { action: 'read', module: 'consent' } as const;
const CREATE = { action: 'create', module: 'consent' } as const;
const UPDATE = { action: 'update', module: 'consent' } as const;

const name = z.string().trim().min(2).max(120);
const nonEmpty = (b: object) => Object.keys(b).length > 0;

const createCategoryBody = z
  .object({
    key: z.string().regex(/^[a-z][a-z0-9_]{1,62}$/),
    name,
    description: z.string().trim().min(2).max(1000),
    essential: z.boolean(),
    purpose_id: z.uuid().nullish(),
    display_order: z.number().int().min(0).max(10_000).optional(),
  })
  .strict();

const updateCategoryBody = z
  .object({
    name: name.optional(),
    description: z.string().trim().min(2).max(1000).optional(),
    purpose_id: z.uuid().nullable().optional(),
    display_order: z.number().int().min(0).max(10_000).optional(),
  })
  .strict()
  .refine(nonEmpty, 'at least one field is required');

const createTrackerBody = z
  .object({
    name,
    provider: z.string().trim().min(1).max(120).nullish(),
    type: z.enum(['COOKIE', 'SCRIPT']),
    pattern: z.string().max(512),
    description: z.string().trim().max(500).nullish(),
    is_active: z.boolean().optional(),
  })
  .strict();

const updateTrackerBody = z
  .object({
    name: name.optional(),
    provider: z.string().trim().min(1).max(120).nullable().optional(),
    pattern: z.string().max(512).optional(),
    description: z.string().trim().max(500).nullable().optional(),
    is_active: z.boolean().optional(),
  })
  .strict()
  .refine(nonEmpty, 'at least one field is required');

/** The purpose that controls a non-essential category must be one the visitor can really consent to. */
async function assertConsentPurpose(db: TenantDb, tenantId: string, purposeId: string) {
  const purpose = await db.purpose.findFirst({
    where: { id: purposeId, tenantId },
    select: { status: true },
  });
  if (!purpose) throw new HttpError(400, 'unknown_purpose', 'The purpose does not exist');
  if (purpose.status !== 'ACTIVE') {
    throw new HttpError(400, 'purpose_retired', 'The purpose is retired');
  }
  const approved = await db.purposeVersion.count({
    where: { tenantId, purposeId, status: 'APPROVED', lawfulGround: 'CONSENT' },
  });
  if (approved === 0) {
    throw new HttpError(
      400,
      'purpose_not_consent_based',
      'A non-essential category needs a purpose with an APPROVED version whose lawful ground is CONSENT',
    );
  }
}

const categoryBody = (c: {
  id: string;
  applicationId: string;
  key: string;
  name: string;
  description: string;
  isEssential: boolean;
  purposeId: string | null;
  displayOrder: number;
  createdAt: Date;
}): Schemas['CookieCategory'] => ({
  id: c.id,
  application_id: c.applicationId,
  key: c.key,
  name: c.name,
  description: c.description,
  essential: c.isEssential,
  purpose_id: c.purposeId,
  display_order: c.displayOrder,
  created_at: iso(c.createdAt),
});

const trackerBody = (t: {
  id: string;
  categoryId: string;
  name: string;
  provider: string | null;
  type: string;
  pattern: string;
  description: string | null;
  isActive: boolean;
  createdAt: Date;
}): Schemas['Tracker'] => ({
  id: t.id,
  category_id: t.categoryId,
  name: t.name,
  provider: t.provider,
  type: t.type as Schemas['Tracker']['type'],
  pattern: t.pattern,
  description: t.description,
  is_active: t.isActive,
  created_at: iso(t.createdAt),
});

function checkPattern(type: string, pattern: string): string {
  const result = validateTrackerPattern(type, pattern);
  if (!result.ok) throw new HttpError(400, 'invalid_pattern', result.reason);
  return result.pattern;
}

export function cookieRoutes() {
  const listCategories = defineRoute({
    method: 'GET',
    path: '/api/v1/applications/:id/cookie-categories',
    auth: 'tenant',
    permission: READ,
    handler: async ({ ctx, params, query }) => {
      const applicationId = requireId(params.id);
      const page = parsePage(query);
      const rows = await withTenant(ctx.db, async (db) => {
        const app = await db.application.findFirst({
          where: { id: applicationId, tenantId: ctx.tenantId },
          select: { id: true },
        });
        if (!app) throw notFound();
        return db.cookieCategory.findMany({
          where: {
            tenantId: ctx.tenantId,
            applicationId,
            ...(page.cursor ? { id: { gt: page.cursor } } : {}),
          },
          orderBy: { id: 'asc' },
          take: page.limit + 1,
        });
      });
      const { data, next_cursor } = toPage(rows, page.limit, (r) => r.id);
      const body: Schemas['CookieCategoryPage'] = { data: data.map(categoryBody), next_cursor };
      return { body };
    },
  });

  const createCategory = defineRoute({
    method: 'POST',
    path: '/api/v1/applications/:id/cookie-categories',
    auth: 'tenant',
    permission: CREATE,
    body: createCategoryBody,
    handler: async ({ ctx, params, body }) => {
      const applicationId = requireId(params.id);
      const purposeId = body.purpose_id ?? null;
      if (body.essential && purposeId) {
        throw new HttpError(
          400,
          'essential_category_has_purpose',
          'An essential category must not have a purpose',
        );
      }
      if (!body.essential && !purposeId) {
        throw new HttpError(400, 'purpose_required', 'A non-essential category needs a purpose_id');
      }
      const row = await withTenant(ctx.db, async (db) => {
        const app = await db.application.findFirst({
          where: { id: applicationId, tenantId: ctx.tenantId },
          select: { id: true },
        });
        if (!app) throw notFound();
        if (purposeId) await assertConsentPurpose(db, ctx.tenantId, purposeId);
        // ponytail: soft cap, not locked; two simultaneous creates can overshoot by one.
        const count = await db.cookieCategory.count({
          where: { tenantId: ctx.tenantId, applicationId },
        });
        if (count >= MAX_CATEGORIES_PER_APPLICATION) {
          throw new HttpError(409, 'category_limit', 'The application has the maximum categories');
        }
        const created = await conflictOnUnique(
          'category_key_exists',
          'A category with this key already exists for the application',
          () =>
            db.cookieCategory.create({
              data: {
                tenantId: ctx.tenantId,
                applicationId,
                key: body.key,
                name: body.name,
                description: body.description,
                isEssential: body.essential,
                purposeId,
                displayOrder: body.display_order ?? 0,
              },
            }),
        );
        await writeAuditEvent(db, ctx.db, {
          action: 'cookie_category.created',
          targetType: 'cookie_category',
          targetId: created.id,
          metadata: { applicationId, essential: created.isEssential, purposeId },
        });
        return created;
      });
      return { status: 201, body: categoryBody(row) };
    },
  });

  const updateCategory = defineRoute({
    method: 'PATCH',
    path: '/api/v1/cookie-categories/:id',
    auth: 'tenant',
    permission: UPDATE,
    body: updateCategoryBody,
    handler: async ({ ctx, params, body }) => {
      const id = requireId(params.id);
      const row = await withTenant(ctx.db, async (db) => {
        const current = await db.cookieCategory.findFirst({
          where: { id, tenantId: ctx.tenantId },
        });
        if (!current) throw notFound();
        let purposeId = current.purposeId;
        if (body.purpose_id !== undefined) {
          if (current.isEssential) {
            if (body.purpose_id !== null) {
              throw new HttpError(
                400,
                'essential_category_has_purpose',
                'An essential category must not have a purpose',
              );
            }
          } else {
            if (body.purpose_id === null) {
              throw new HttpError(
                400,
                'purpose_required',
                'A non-essential category needs a purpose_id',
              );
            }
            if (body.purpose_id !== current.purposeId) {
              await assertConsentPurpose(db, ctx.tenantId, body.purpose_id);
            }
            purposeId = body.purpose_id;
          }
        }
        const updated = await db.cookieCategory.update({
          where: { tenantId_id: { tenantId: ctx.tenantId, id } },
          data: {
            ...(body.name === undefined ? {} : { name: body.name }),
            ...(body.description === undefined ? {} : { description: body.description }),
            ...(body.display_order === undefined ? {} : { displayOrder: body.display_order }),
            purposeId,
          },
        });
        await writeAuditEvent(db, ctx.db, {
          action: 'cookie_category.updated',
          targetType: 'cookie_category',
          targetId: id,
          metadata: {
            applicationId: current.applicationId,
            changedCount: Object.keys(body).length,
            purposeId,
          },
        });
        return updated;
      });
      return { body: categoryBody(row) };
    },
  });

  const listTrackers = defineRoute({
    method: 'GET',
    path: '/api/v1/cookie-categories/:id/trackers',
    auth: 'tenant',
    permission: READ,
    handler: async ({ ctx, params, query }) => {
      const categoryId = requireId(params.id);
      const page = parsePage(query);
      const rows = await withTenant(ctx.db, async (db) => {
        const category = await db.cookieCategory.findFirst({
          where: { id: categoryId, tenantId: ctx.tenantId },
          select: { id: true },
        });
        if (!category) throw notFound();
        return db.tracker.findMany({
          where: {
            tenantId: ctx.tenantId,
            categoryId,
            ...(page.cursor ? { id: { gt: page.cursor } } : {}),
          },
          orderBy: { id: 'asc' },
          take: page.limit + 1,
        });
      });
      const { data, next_cursor } = toPage(rows, page.limit, (r) => r.id);
      const body: Schemas['TrackerPage'] = { data: data.map(trackerBody), next_cursor };
      return { body };
    },
  });

  const createTracker = defineRoute({
    method: 'POST',
    path: '/api/v1/cookie-categories/:id/trackers',
    auth: 'tenant',
    permission: CREATE,
    body: createTrackerBody,
    handler: async ({ ctx, params, body }) => {
      const categoryId = requireId(params.id);
      const pattern = checkPattern(body.type, body.pattern);
      const row = await withTenant(ctx.db, async (db) => {
        const category = await db.cookieCategory.findFirst({
          where: { id: categoryId, tenantId: ctx.tenantId },
          select: { id: true, applicationId: true },
        });
        if (!category) throw notFound();
        const where = { tenantId: ctx.tenantId, categoryId };
        if ((await db.tracker.count({ where })) >= MAX_TRACKERS_PER_CATEGORY) {
          throw new HttpError(409, 'tracker_limit', 'The category has the maximum trackers');
        }
        if (await db.tracker.findFirst({ where: { ...where, type: body.type, pattern } })) {
          throw new HttpError(409, 'tracker_exists', 'This tracker is already in the category');
        }
        const created = await db.tracker.create({
          data: {
            tenantId: ctx.tenantId,
            applicationId: category.applicationId,
            categoryId,
            name: body.name,
            provider: body.provider ?? null,
            type: body.type,
            pattern,
            description: body.description ?? null,
            isActive: body.is_active ?? true,
          },
        });
        await writeAuditEvent(db, ctx.db, {
          action: 'tracker.created',
          targetType: 'tracker',
          targetId: created.id,
          metadata: { categoryId, type: created.type, isActive: created.isActive },
        });
        return created;
      });
      return { status: 201, body: trackerBody(row) };
    },
  });

  const updateTracker = defineRoute({
    method: 'PATCH',
    path: '/api/v1/trackers/:id',
    auth: 'tenant',
    permission: UPDATE,
    body: updateTrackerBody,
    handler: async ({ ctx, params, body }) => {
      const id = requireId(params.id);
      const row = await withTenant(ctx.db, async (db) => {
        const current = await db.tracker.findFirst({ where: { id, tenantId: ctx.tenantId } });
        if (!current) throw notFound();
        const pattern =
          body.pattern === undefined ? current.pattern : checkPattern(current.type, body.pattern);
        if (
          body.pattern !== undefined &&
          pattern !== current.pattern &&
          (await db.tracker.findFirst({
            where: {
              tenantId: ctx.tenantId,
              categoryId: current.categoryId,
              type: current.type,
              pattern,
              NOT: { id },
            },
          }))
        ) {
          throw new HttpError(409, 'tracker_exists', 'This tracker is already in the category');
        }
        const updated = await db.tracker.update({
          where: { tenantId_id: { tenantId: ctx.tenantId, id } },
          data: {
            ...(body.name === undefined ? {} : { name: body.name }),
            ...(body.provider === undefined ? {} : { provider: body.provider }),
            ...(body.description === undefined ? {} : { description: body.description }),
            ...(body.is_active === undefined ? {} : { isActive: body.is_active }),
            pattern,
          },
        });
        await writeAuditEvent(db, ctx.db, {
          action: 'tracker.updated',
          targetType: 'tracker',
          targetId: id,
          metadata: {
            categoryId: current.categoryId,
            changedCount: Object.keys(body).length,
            isActive: updated.isActive,
          },
        });
        return updated;
      });
      return { body: trackerBody(row) };
    },
  });

  return [
    listCategories,
    createCategory,
    updateCategory,
    listTrackers,
    createTracker,
    updateTracker,
  ];
}
