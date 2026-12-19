/** M09: notices. draft -> approved -> published -> superseded; content is structured JSON, never HTML. */
import { HttpError, defineRoute, notFound, parsePage, toPage } from '@dpdp/auth';
import { withTenant, writeAuditEvent } from '@dpdp/database';
import { NoticeLocaleError, assertNoticeLocale } from '@dpdp/i18n';
import { EVENT_VERSIONS, type Schemas } from '@dpdp/shared-types';
import { z } from 'zod';
import {
  localeSchema,
  missingRequiredLinks,
  noticeContentHash,
  noticeContentSchema,
} from './notice-content.js';
import { tenantLocaleSettings } from './locales.js';
import { conflictOnUnique, iso, isoOrNull, requireId } from './util.js';

const createBody = z
  .object({
    name: z.string().trim().min(2).max(160),
    channel: z.enum(['WEB', 'MOBILE_APP', 'EMAIL', 'SMS', 'PAPER', 'IN_PERSON', 'OTHER']),
    application_id: z.uuid().optional(),
    is_legacy_notice: z.boolean().default(false),
  })
  .strict();

const versionBody = z
  .object({
    locale: localeSchema,
    title: z
      .string()
      .trim()
      .min(2)
      .max(200)
      .refine((s) => !/[<>]/.test(s), 'markup is not allowed'),
    content: noticeContentSchema,
    purposes: z
      .array(
        z
          .object({
            purpose_version_id: z.uuid(),
            is_optional: z.boolean().default(true),
            display_order: z.number().int().min(0).max(1000).default(0),
          })
          .strict(),
      )
      .min(1)
      .max(50),
  })
  .strict()
  .refine(
    (b) => new Set(b.purposes.map((p) => p.purpose_version_id)).size === b.purposes.length,
    'duplicate purpose versions',
  );

export function noticeRoutes() {
  const list = defineRoute({
    method: 'GET',
    path: '/api/v1/notices',
    auth: 'tenant',
    permission: { action: 'read', module: 'notices' },
    handler: async ({ ctx, query }) => {
      const page = parsePage(query);
      const rows = await withTenant(ctx.db, (db) =>
        db.notice.findMany({
          where: { tenantId: ctx.tenantId, ...(page.cursor ? { id: { gt: page.cursor } } : {}) },
          include: {
            // No `content`: the list stays small. One version is read with GET /notices/:id/versions/:versionId.
            versions: {
              orderBy: [{ locale: 'asc' }, { version: 'asc' }],
              select: {
                id: true,
                noticeId: true,
                version: true,
                locale: true,
                title: true,
                status: true,
                contentHash: true,
                createdById: true,
                approvedAt: true,
                publishedAt: true,
                supersededAt: true,
                createdAt: true,
              },
            },
          },
          orderBy: { id: 'asc' },
          take: page.limit + 1,
        }),
      );
      const { data, next_cursor } = toPage(rows, page.limit, (r) => r.id);
      const body: Schemas['NoticePage'] = {
        data: data.map((n) => ({
          id: n.id,
          name: n.name,
          channel: n.channel,
          application_id: n.applicationId,
          is_legacy_notice: n.isLegacyNotice,
          created_at: iso(n.createdAt),
          versions: n.versions.map((v) => ({
            id: v.id,
            notice_id: v.noticeId,
            version: v.version,
            locale: v.locale,
            title: v.title,
            status: v.status,
            content_hash: v.contentHash,
            created_by_id: v.createdById,
            approved_at: isoOrNull(v.approvedAt),
            published_at: isoOrNull(v.publishedAt),
            superseded_at: isoOrNull(v.supersededAt),
            created_at: iso(v.createdAt),
          })),
        })),
        next_cursor,
      };
      return { body };
    },
  });

  const create = defineRoute({
    method: 'POST',
    path: '/api/v1/notices',
    auth: 'tenant',
    permission: { action: 'create', module: 'notices' },
    body: createBody,
    handler: async ({ ctx, body }) => {
      const notice = await withTenant(ctx.db, async (db) => {
        if (body.application_id) {
          const app = await db.application.findFirst({
            where: { id: body.application_id, tenantId: ctx.tenantId },
            select: { id: true },
          });
          if (!app) throw new HttpError(400, 'unknown_application', 'Application not found');
        }
        const row = await db.notice.create({
          data: {
            tenantId: ctx.tenantId,
            applicationId: body.application_id ?? null,
            name: body.name,
            channel: body.channel,
            isLegacyNotice: body.is_legacy_notice,
          },
        });
        await writeAuditEvent(db, ctx.db, {
          action: 'notice.created',
          targetType: 'notice',
          targetId: row.id,
          metadata: { channel: row.channel, isLegacyNotice: row.isLegacyNotice },
        });
        return row;
      });
      const response: Schemas['CreatedResource'] = { id: notice.id };
      return { status: 201, body: response };
    },
  });

  const createVersion = defineRoute({
    method: 'POST',
    path: '/api/v1/notices/:id/versions',
    auth: 'tenant',
    permission: { action: 'create', module: 'notices' },
    body: versionBody,
    handler: async ({ ctx, params, body }) => {
      const noticeId = requireId(params.id);
      const row = await withTenant(ctx.db, async (db) => {
        const notice = await db.notice.findFirst({
          where: { id: noticeId, tenantId: ctx.tenantId },
          select: { id: true },
        });
        if (!notice) throw notFound();
        // M35: only a language the workspace may publish in, stored in canonical form.
        let locale: string;
        try {
          locale = assertNoticeLocale(body.locale, await tenantLocaleSettings(db, ctx.tenantId));
        } catch (e) {
          if (e instanceof NoticeLocaleError) throw new HttpError(400, e.code, e.message);
          throw e;
        }
        const ids = body.purposes.map((p) => p.purpose_version_id);
        const found = await db.purposeVersion.findMany({
          where: { tenantId: ctx.tenantId, id: { in: ids } },
          select: { id: true, status: true },
        });
        if (found.length !== ids.length) {
          throw new HttpError(400, 'unknown_purpose_version', 'A purpose version does not exist');
        }
        if (found.some((p) => p.status !== 'APPROVED')) {
          throw new HttpError(
            409,
            'purpose_version_not_approved',
            'Only APPROVED purpose versions can be listed in a notice',
          );
        }
        const latest = await db.noticeVersion.findFirst({
          where: { tenantId: ctx.tenantId, noticeId, locale },
          orderBy: { version: 'desc' },
          select: { version: true },
        });
        const version = await conflictOnUnique(
          'version_conflict',
          'Version already exists, retry',
          () =>
            db.noticeVersion.create({
              data: {
                tenantId: ctx.tenantId,
                noticeId,
                version: (latest?.version ?? 0) + 1,
                locale,
                title: body.title,
                content: body.content,
                createdById: ctx.userId,
              },
            }),
        );
        await db.noticeVersionPurpose.createMany({
          data: body.purposes.map((p) => ({
            tenantId: ctx.tenantId,
            noticeVersionId: version.id,
            purposeVersionId: p.purpose_version_id,
            isOptional: p.is_optional,
            displayOrder: p.display_order,
          })),
        });
        await writeAuditEvent(db, ctx.db, {
          action: 'notice_version.created',
          targetType: 'notice_version',
          targetId: version.id,
          metadata: {
            noticeId,
            version: version.version,
            locale: version.locale,
            purposeCount: body.purposes.length,
          },
        });
        return version;
      });
      const response: Schemas['NoticeVersionSummary'] = {
        id: row.id,
        notice_id: noticeId,
        version: row.version,
        locale: row.locale,
        status: row.status,
        content_hash: row.contentHash,
      };
      return { status: 201, body: response };
    },
  });

  const getVersion = defineRoute({
    method: 'GET',
    path: '/api/v1/notices/:id/versions/:versionId',
    auth: 'tenant',
    permission: { action: 'read', module: 'notices' },
    handler: async ({ ctx, params }) => {
      const noticeId = requireId(params.id);
      const versionId = requireId(params.versionId);
      const v = await withTenant(ctx.db, (db) =>
        db.noticeVersion.findFirst({
          where: { id: versionId, noticeId, tenantId: ctx.tenantId },
          include: {
            purposes: { orderBy: [{ displayOrder: 'asc' }, { id: 'asc' }] },
          },
        }),
      );
      if (!v) throw notFound();
      const body: Schemas['NoticeVersion'] = {
        id: v.id,
        notice_id: v.noticeId,
        version: v.version,
        locale: v.locale,
        status: v.status,
        content_hash: v.contentHash,
        title: v.title,
        // Returned exactly as stored.
        content: v.content as Schemas['NoticeContent'],
        purposes: v.purposes.map((p) => ({
          purpose_version_id: p.purposeVersionId,
          is_optional: p.isOptional,
          display_order: p.displayOrder,
        })),
        approved_at: isoOrNull(v.approvedAt),
        published_at: isoOrNull(v.publishedAt),
        superseded_at: isoOrNull(v.supersededAt),
        created_at: iso(v.createdAt),
      };
      return { body };
    },
  });

  const approve = defineRoute({
    method: 'POST',
    path: '/api/v1/notice-versions/:id/approve',
    auth: 'tenant',
    permission: { action: 'approve', module: 'notices' },
    handler: async ({ ctx, params }) => {
      const id = requireId(params.id);
      const result = await withTenant(ctx.db, async (db) => {
        const v = await db.noticeVersion.findFirst({
          where: { id, tenantId: ctx.tenantId },
          include: { purposes: true },
        });
        if (!v) throw notFound();
        if (v.status !== 'DRAFT') {
          throw new HttpError(409, 'invalid_transition', `Version is ${v.status}, expected DRAFT`);
        }
        // Re-validate what is stored (never trust that it was valid when written).
        const content = noticeContentSchema.safeParse(v.content);
        if (!content.success) {
          throw new HttpError(400, 'invalid_notice_content', 'Stored content failed validation');
        }
        const missing = missingRequiredLinks(content.data);
        if (missing.length > 0) {
          throw new HttpError(
            400,
            'notice_content_incomplete',
            `The notice needs a ${missing.join(' and a ')} before approval`,
          );
        }
        const contentHash = noticeContentHash({
          locale: v.locale,
          title: v.title,
          content: content.data,
          purposes: v.purposes,
        });
        const updated = await db.noticeVersion.updateMany({
          where: { id, tenantId: ctx.tenantId, status: 'DRAFT' },
          data: {
            status: 'APPROVED',
            contentHash,
            approvedById: ctx.userId,
            approvedAt: new Date(),
          },
        });
        if (updated.count !== 1) {
          throw new HttpError(409, 'invalid_transition', 'Version changed, reload and retry');
        }
        await writeAuditEvent(db, ctx.db, {
          action: 'notice_version.approved',
          targetType: 'notice_version',
          targetId: id,
          // The hash lives on the row; hex digests can trip the audit guard's long-digit rule.
          metadata: { noticeId: v.noticeId, version: v.version },
        });
        return { v, contentHash };
      });
      const response: Schemas['NoticeVersionSummary'] = {
        id,
        notice_id: result.v.noticeId,
        version: result.v.version,
        locale: result.v.locale,
        status: 'APPROVED',
        content_hash: result.contentHash,
      };
      return { body: response };
    },
  });

  const publish = defineRoute({
    method: 'POST',
    path: '/api/v1/notices/:id/publish',
    auth: 'tenant',
    permission: { action: 'approve', module: 'notices' },
    body: z.object({ notice_version_id: z.uuid() }).strict(),
    handler: async ({ ctx, params, body }) => {
      const noticeId = requireId(params.id);
      const result = await withTenant(ctx.db, async (db) => {
        const v = await db.noticeVersion.findFirst({
          where: { id: body.notice_version_id, noticeId, tenantId: ctx.tenantId },
          include: { purposes: { include: { purposeVersion: { select: { status: true } } } } },
        });
        if (!v) throw notFound();
        if (v.status !== 'APPROVED') {
          throw new HttpError(
            409,
            'invalid_transition',
            `Version is ${v.status}, expected APPROVED`,
          );
        }
        if (v.purposes.some((p) => p.purposeVersion.status !== 'APPROVED')) {
          throw new HttpError(
            409,
            'purpose_version_not_approved',
            'A listed purpose version is no longer APPROVED',
          );
        }
        const now = new Date();
        // Supersede first: the database allows one PUBLISHED version per notice and locale.
        const previous = await db.noticeVersion.findFirst({
          where: { tenantId: ctx.tenantId, noticeId, locale: v.locale, status: 'PUBLISHED' },
          select: { id: true },
        });
        if (previous) {
          await db.noticeVersion.updateMany({
            where: { id: previous.id, tenantId: ctx.tenantId, status: 'PUBLISHED' },
            data: { status: 'SUPERSEDED', supersededAt: now },
          });
        }
        const updated = await db.noticeVersion.updateMany({
          where: { id: v.id, tenantId: ctx.tenantId, status: 'APPROVED' },
          data: { status: 'PUBLISHED', publishedById: ctx.userId, publishedAt: now },
        });
        if (updated.count !== 1) {
          throw new HttpError(409, 'invalid_transition', 'Version changed, reload and retry');
        }
        // Same transaction as the state change (docs/events.md): never lost, never sent on rollback.
        await db.outboxEvent.create({
          data: {
            tenantId: ctx.tenantId,
            eventType: 'notice.published',
            aggregateType: 'notice',
            aggregateId: noticeId,
            occurredAt: now,
            payload: {
              version: EVENT_VERSIONS['notice.published'],
              actor: { type: 'USER', id: ctx.userId },
              subject_ref: null,
              data: { notice_id: noticeId, notice_version_id: v.id, locale: v.locale },
            },
          },
        });
        await writeAuditEvent(db, ctx.db, {
          action: 'notice_version.published',
          targetType: 'notice_version',
          targetId: v.id,
          metadata: {
            noticeId,
            version: v.version,
            locale: v.locale,
            supersededVersionId: previous?.id ?? null,
          },
        });
        return { v, previousId: previous?.id ?? null };
      });
      const response: Schemas['NoticePublished'] = {
        id: result.v.id,
        notice_id: noticeId,
        locale: result.v.locale,
        status: 'PUBLISHED',
        superseded_version_id: result.previousId,
      };
      return { body: response };
    },
  });

  return [list, create, createVersion, getVersion, approve, publish];
}
