/** M14 admin: the tenant's privacy centre. CLIENT_ADMIN and PRIVACY_OFFICER (consent:manage). */
import { HttpError, defineRoute, notFound } from '@dpdp/auth';
import type { EnvelopeCipher } from '@dpdp/crypto';
import { withTenant, writeAuditEvent, type TenantDb } from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import { brandingSchema, updateCentreBody, type Branding } from './branding.js';
import { GRIEVANCE_SLA_MAX_DAYS, validGrievanceSla } from './case-support.js';
import { openContact } from './settings.js';
import { conflictOnUnique, iso } from './util.js';

const MANAGE = { action: 'manage', module: 'consent' } as const;
const LOGO_MIME = new Set(['image/png', 'image/jpeg', 'image/webp']);

type Row = {
  id: string;
  slug: string;
  displayName: string;
  branding: unknown;
  isPublished: boolean;
  publishedAt: Date | null;
};

export function centreBody(r: Row): Schemas['PrivacyCentreSettings'] {
  return {
    id: r.id,
    slug: r.slug,
    display_name: r.displayName,
    // Re-parse so nothing outside the allow-list can ever be served, whatever is in the column.
    branding: brandingSchema.catch({}).parse(r.branding),
    is_published: r.isPublished,
    published_at: r.publishedAt ? iso(r.publishedAt) : null,
  };
}

async function checkLogo(db: TenantDb, tenantId: string, branding: Branding) {
  if (!branding.logo_file_id) return;
  const file = await db.fileObject.findFirst({
    where: { id: branding.logo_file_id, tenantId, deletedAt: null },
    select: { mimeType: true, scanStatus: true },
  });
  if (!file || !LOGO_MIME.has(file.mimeType) || file.scanStatus !== 'CLEAN') {
    throw new HttpError(
      400,
      'invalid_logo',
      'logo_file_id must be a scanned PNG, JPEG or WebP file of this workspace',
    );
  }
}

export function centreRoutes(cipherOf: () => EnvelopeCipher) {
  const get = defineRoute({
    method: 'GET',
    path: '/api/v1/privacy-centre',
    auth: 'tenant',
    permission: MANAGE,
    handler: async ({ ctx }) => {
      const row = await withTenant(ctx.db, (db) =>
        db.privacyCentre.findFirst({ where: { tenantId: ctx.tenantId } }),
      );
      if (!row) throw notFound();
      return { body: centreBody(row) };
    },
  });

  const put = defineRoute({
    method: 'PUT',
    path: '/api/v1/privacy-centre',
    auth: 'tenant',
    permission: MANAGE,
    body: updateCentreBody,
    handler: async ({ ctx, body }) => {
      const row = await withTenant(ctx.db, async (db) => {
        await checkLogo(db, ctx.tenantId, body.branding);
        const current = await db.privacyCentre.findFirst({ where: { tenantId: ctx.tenantId } });
        if (current?.isPublished && current.slug !== body.slug) {
          throw new HttpError(
            409,
            'slug_locked',
            'Unpublish the privacy centre before changing its slug',
          );
        }
        const data = {
          slug: body.slug,
          displayName: body.display_name,
          branding: body.branding,
        };
        const saved = await conflictOnUnique('slug_taken', 'This slug is already in use', () =>
          current
            ? db.privacyCentre.update({ where: { id: current.id }, data })
            : db.privacyCentre.create({ data: { ...data, tenantId: ctx.tenantId } }),
        );
        await writeAuditEvent(db, ctx.db, {
          action: current ? 'privacy_centre.updated' : 'privacy_centre.created',
          targetType: 'privacy_centre',
          targetId: saved.id,
          metadata: {
            slugChanged: current ? current.slug !== body.slug : true,
            brandingKeyCount: Object.keys(body.branding).length,
          },
        });
        return saved;
      });
      return { body: centreBody(row) };
    },
  });

  const setPublished = (path: string, publish: boolean) =>
    defineRoute({
      method: 'POST',
      path,
      auth: 'tenant',
      permission: MANAGE,
      handler: async ({ ctx }) => {
        const row = await withTenant(ctx.db, async (db) => {
          const current = await db.privacyCentre.findFirst({ where: { tenantId: ctx.tenantId } });
          if (!current) throw notFound();
          let noticeCount = 0;
          if (publish) {
            const profile = await db.tenantProfile.findUnique({
              where: { tenantId: ctx.tenantId },
            });
            const contact = await openContact(cipherOf(), ctx.tenantId, profile);
            if (!contact.name?.trim() || !contact.email?.trim()) {
              throw new HttpError(
                400,
                'privacy_contact_required',
                'Set the privacy contact name and email in the privacy centre settings first',
              );
            }
            // The published grievance period must be 1 to 90 days (Rule 14): never publish a longer one.
            if (!validGrievanceSla(profile?.grievanceSlaDays)) {
              throw new HttpError(
                400,
                'grievance_sla_invalid',
                `Set the grievance response period to between 1 and ${GRIEVANCE_SLA_MAX_DAYS} days in the organisation profile first`,
              );
            }
            noticeCount = await db.noticeVersion.count({
              where: { tenantId: ctx.tenantId, status: 'PUBLISHED' },
            });
            if (noticeCount === 0) {
              throw new HttpError(
                400,
                'no_published_notice',
                'Publish at least one notice before publishing the privacy centre',
              );
            }
          }
          const saved = await db.privacyCentre.update({
            where: { id: current.id },
            data: publish
              ? { isPublished: true, publishedAt: current.publishedAt ?? new Date() }
              : { isPublished: false },
          });
          await writeAuditEvent(db, ctx.db, {
            action: publish ? 'privacy_centre.published' : 'privacy_centre.unpublished',
            targetType: 'privacy_centre',
            targetId: saved.id,
            metadata: { noticeCount },
          });
          return saved;
        });
        return { body: centreBody(row) };
      },
    });

  return [
    get,
    put,
    setPublished('/api/v1/privacy-centre/publish', true),
    setPublished('/api/v1/privacy-centre/unpublish', false),
  ];
}
