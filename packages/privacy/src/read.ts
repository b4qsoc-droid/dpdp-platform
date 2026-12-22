/** M14 public reads: the tenant-branded centre and exact published notice content. No session. */
import { defineRoute, notFound } from '@dpdp/auth';
import { withTenant } from '@dpdp/database';
import { noticeLocalesForDataPrincipal, normalizeLocale } from '@dpdp/i18n';
import type { Schemas } from '@dpdp/shared-types';
import { brandingSchema } from './branding.js';
import { tenantLocaleSettings } from './locales.js';
import { iso, requireId } from './util.js';
import { limitPublic, publishedCentre, type PrivacyRuntime } from './runtime.js';
import { openContact } from './settings.js';

const READ_LIMITS = {
  ip: { window: 60, max: 120 },
  slug: { window: 60, max: 1200 },
};

export function readRoutes(rt: PrivacyRuntime) {
  const centre = defineRoute({
    method: 'GET',
    path: '/api/v1/public/privacy-centres/:slug',
    auth: 'public',
    handler: async ({ ctx, params, query, request }) => {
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
          select: { id: true, noticeId: true, title: true, locale: true, version: true },
        });
        return { row, profile, notices, settings: await tenantLocaleSettings(db, c.tenantId) };
      });
      // M35: one version per notice, in the locale this Data Principal asked for (?locale=, then
      // Accept-Language), else the workspace default. A notice with no usable published locale is left out.
      const byNotice = new Map<string, typeof data.notices>();
      for (const n of data.notices)
        byNotice.set(n.noticeId, [...(byNotice.get(n.noticeId) ?? []), n]);
      const notices = [...byNotice.values()].flatMap((versions) => {
        const chosen = noticeLocalesForDataPrincipal(
          data.settings,
          versions.map((v) => v.locale),
          {
            requested: query.get('locale'),
            acceptLanguage: request.headers.get('accept-language'),
          },
        );
        const v = versions.find((x) => normalizeLocale(x.locale) === chosen);
        return v ? [{ id: v.id, title: v.title, locale: v.locale, version: v.version }] : [];
      });
      const contact = await openContact(rt.cipher(), c.tenantId, data.profile);
      const officer = contact.grievance_officer;
      const body: Schemas['PublicPrivacyCentre'] = {
        display_name: data.row.displayName,
        branding: brandingSchema.catch({}).parse(data.row.branding),
        privacy_contact: {
          name: contact.name,
          email: contact.email,
          phone: data.profile?.privacyContactPhone ?? null,
          postal_address: contact.postal_address,
        },
        grievance_officer: officer.name && officer.email ? officer : { name: null, email: null },
        notices,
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
