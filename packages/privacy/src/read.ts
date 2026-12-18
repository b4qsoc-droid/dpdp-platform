/** M14 public reads: the tenant-branded centre and exact published notice content. No session. */
import { defineRoute, notFound } from '@dpdp/auth';
import { withTenant } from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import { brandingSchema } from './branding.js';
import { iso, requireId } from './util.js';
import { limitPublic, publishedCentre, type PrivacyRuntime } from './runtime.js';

const READ_LIMITS = {
  ip: { window: 60, max: 120 },
  slug: { window: 60, max: 1200 },
};

export function readRoutes(rt: PrivacyRuntime) {
  const centre = defineRoute({
    method: 'GET',
    path: '/api/v1/public/privacy-centres/:slug',
    auth: 'public',
    handler: async ({ ctx, params, request }) => {
      const slug = params.slug!;
      await limitPublic(rt, 'read', slug, request, READ_LIMITS);
      const c = await publishedCentre(rt, slug, request, ctx.requestId);
      const data = await withTenant(c.db, async (db) => {
        const row = await db.privacyCentre.findFirstOrThrow({ where: { tenantId: c.tenantId } });
        const profile = await db.tenantProfile.findUnique({ where: { tenantId: c.tenantId } });
        const notices = await db.noticeVersion.findMany({
          where: { tenantId: c.tenantId, status: 'PUBLISHED' },
          orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
          take: 100,
          select: { id: true, title: true, locale: true, version: true },
        });
        return { row, profile, notices };
      });
      const body: Schemas['PublicPrivacyCentre'] = {
        display_name: data.row.displayName,
        branding: brandingSchema.catch({}).parse(data.row.branding),
        privacy_contact: {
          name: data.profile?.privacyContactName ?? null,
          email: data.profile?.privacyContactEmail ?? null,
          phone: data.profile?.privacyContactPhone ?? null,
        },
        notices: data.notices,
        grievance_sla_days: data.profile?.grievanceSlaDays ?? 30,
      };
      return { body };
    },
  });

  const notice = defineRoute({
    method: 'GET',
    path: '/api/v1/public/privacy-centres/:slug/notices/:noticeVersionId',
    auth: 'public',
    handler: async ({ ctx, params, request }) => {
      const slug = params.slug!;
      await limitPublic(rt, 'read', slug, request, READ_LIMITS);
      const c = await publishedCentre(rt, slug, request, ctx.requestId);
      const id = requireId(params.noticeVersionId);
      // A superseded version stays readable: a consent receipt points at the exact version shown.
      const v = await withTenant(c.db, (db) =>
        db.noticeVersion.findFirst({
          where: { id, tenantId: c.tenantId, status: { in: ['PUBLISHED', 'SUPERSEDED'] } },
          select: {
            id: true,
            title: true,
            locale: true,
            version: true,
            publishedAt: true,
            content: true,
          },
        }),
      );
      if (!v) throw notFound();
      const body: Schemas['PublicNoticeVersion'] = {
        id: v.id,
        title: v.title,
        locale: v.locale,
        version: v.version,
        published_at: v.publishedAt ? iso(v.publishedAt) : null,
        content: v.content as Record<string, unknown>,
      };
      return { body };
    },
  });

  return [centre, notice];
}
