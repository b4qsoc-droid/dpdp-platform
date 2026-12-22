/**
 * M14 admin: privacy contact, grievance officer and the rights response period.
 *
 * Names, emails and the postal address are personal data: they are sealed (`enc1:<base64>`, the shared
 * EnvelopeCipher, context `<tenantId>:tenant_profiles.<column>`) in the tenant profile. Nothing is
 * defaulted: every field is null until the tenant sets it, `rights_response_days` included.
 * Gated on consent:manage (the module the D2 admin screens share), not tenant_admin.
 */
import { defineRoute } from '@dpdp/auth';
import type { EnvelopeCipher } from '@dpdp/crypto';
import { withTenant, writeAuditEvent } from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import { z } from 'zod';
import { seal, unseal } from './case-support.js';

const MANAGE = { action: 'manage', module: 'consent' } as const;
export const RIGHTS_RESPONSE_MAX_DAYS = 365;

const COL = {
  contactName: 'tenant_profiles.privacy_contact_name',
  contactEmail: 'tenant_profiles.privacy_contact_email',
  address: 'tenant_profiles.privacy_contact_address',
  officerName: 'tenant_profiles.grievance_officer_name',
  officerEmail: 'tenant_profiles.grievance_officer_email',
} as const;

// "" and whitespace mean "not set".
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((v) => v || null);
const email = z
  .union([z.literal(''), z.email().max(254)])
  .nullable()
  .transform((v) => v || null);

export const updateSettingsBody = z
  .object({
    privacy_contact: z.object({ name: text(120), email, postal_address: text(500) }).strict(),
    grievance_officer: z.object({ name: text(120), email }).strict(),
    rights_response_days: z.number().int().min(1).max(RIGHTS_RESPONSE_MAX_DAYS).nullable(),
  })
  .strict()
  .refine((b) => !!b.grievance_officer.name === !!b.grievance_officer.email, {
    path: ['grievance_officer'],
    message: 'Give the grievance officer both a name and an email, or neither',
  });

type Profile = {
  privacyContactName: string | null;
  privacyContactEmail: string | null;
  privacyContactAddress: string | null;
  grievanceOfficerName: string | null;
  grievanceOfficerEmail: string | null;
  rightsResponseDays: number | null;
};

/**
 * Reads a profile text column. ponytail: rows saved before this module sealed the contact hold plain
 * text; they are served as is (it is published on the centre anyway) and sealed on the next save.
 * Drop the fallback once no such row can exist.
 */
const open = (cipher: EnvelopeCipher, tenantId: string, col: string, stored: string | null) =>
  stored && !stored.startsWith('enc1:') ? stored : unseal(cipher, tenantId, col, stored);

/** The profile's contact fields in the clear, for the admin screen, the public centre and publish. */
export async function openContact(cipher: EnvelopeCipher, tenantId: string, p: Profile | null) {
  const [name, email, postal_address, officerName, officerEmail] = await Promise.all([
    open(cipher, tenantId, COL.contactName, p?.privacyContactName ?? null),
    open(cipher, tenantId, COL.contactEmail, p?.privacyContactEmail ?? null),
    open(cipher, tenantId, COL.address, p?.privacyContactAddress ?? null),
    open(cipher, tenantId, COL.officerName, p?.grievanceOfficerName ?? null),
    open(cipher, tenantId, COL.officerEmail, p?.grievanceOfficerEmail ?? null),
  ]);
  return {
    name,
    email,
    postal_address,
    grievance_officer: { name: officerName, email: officerEmail },
  };
}

async function body(
  cipher: EnvelopeCipher,
  tenantId: string,
  p: Profile | null,
): Promise<Schemas['PrivacyCentreContactSettings']> {
  const c = await openContact(cipher, tenantId, p);
  return {
    privacy_contact: { name: c.name, email: c.email, postal_address: c.postal_address },
    grievance_officer: c.grievance_officer,
    rights_response_days: p?.rightsResponseDays ?? null,
  };
}

export function settingsRoutes(cipherOf: () => EnvelopeCipher) {
  const get = defineRoute({
    method: 'GET',
    path: '/api/v1/privacy-centre/settings',
    auth: 'tenant',
    permission: MANAGE,
    handler: async ({ ctx }) => {
      const p = await withTenant(ctx.db, (db) =>
        db.tenantProfile.findUnique({ where: { tenantId: ctx.tenantId } }),
      );
      return { body: await body(cipherOf(), ctx.tenantId, p) };
    },
  });

  const put = defineRoute({
    method: 'PUT',
    path: '/api/v1/privacy-centre/settings',
    auth: 'tenant',
    permission: MANAGE,
    body: updateSettingsBody,
    handler: async ({ ctx, body: b }) => {
      const cipher = cipherOf();
      const t = ctx.tenantId;
      const data = {
        privacyContactName: await seal(cipher, t, COL.contactName, b.privacy_contact.name),
        privacyContactEmail: await seal(cipher, t, COL.contactEmail, b.privacy_contact.email),
        privacyContactAddress: await seal(cipher, t, COL.address, b.privacy_contact.postal_address),
        grievanceOfficerName: await seal(cipher, t, COL.officerName, b.grievance_officer.name),
        grievanceOfficerEmail: await seal(cipher, t, COL.officerEmail, b.grievance_officer.email),
        rightsResponseDays: b.rights_response_days,
      };
      const saved = await withTenant(ctx.db, async (db) => {
        const existing = await db.tenantProfile.findUnique({ where: { tenantId: t } });
        // A workspace created through onboarding has no profile row yet; legal_name falls back to the
        // workspace name exactly as the document generator does.
        const row = existing
          ? await db.tenantProfile.update({ where: { tenantId: t }, data })
          : await db.tenantProfile.create({
              data: {
                ...data,
                tenantId: t,
                legalName: (await db.tenant.findUniqueOrThrow({ where: { id: t } })).name,
              },
            });
        await writeAuditEvent(db, ctx.db, {
          action: 'privacy_centre.settings_updated',
          targetType: 'tenant_profile',
          targetId: row.id,
          metadata: {
            contactSet: !!b.privacy_contact.name && !!b.privacy_contact.email,
            addressSet: !!b.privacy_contact.postal_address,
            officerSet: !!b.grievance_officer.name,
            rightsResponseDays: b.rights_response_days,
          },
        });
        return row;
      });
      return { body: await body(cipher, t, saved) };
    },
  });

  return [get, put];
}
