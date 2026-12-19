/**
 * M35 tenant language settings.
 *
 * The list always shows every platform language; only those the platform has APPROVED (Phase 1: English)
 * can be enabled. The workspace default locale is always enabled and cannot be disabled. An enabled
 * language is a `tenant_languages` row with `is_approved = true` and who enabled it; disabling deletes the
 * row (the audit trail keeps the history).
 *
 * The same rules are what D2's notice versions use through @dpdp/i18n `assertNoticeLocale` (see
 * docs/ARCHITECTURE.md §5.13), so a notice can never be published in a language a tenant cannot enable.
 */
import { withTenant, writeAuditEvent, type TenantDb } from '@dpdp/database';
import {
  DEFAULT_LOCALE,
  PLATFORM_LANGUAGES,
  isPlatformApproved,
  normalizeLocale,
} from '@dpdp/i18n';
import type { Schemas } from '@dpdp/shared-types';
import type { TenantRequestContext } from './context.js';
import { HttpError, notFound } from './errors.js';
import { defineRoute, type RouteDefinition } from './http.js';

/** tenant_profiles.default_locale; a workspace without a profile yet uses the platform default. */
async function workspaceDefaultLocale(db: TenantDb, tenantId: string): Promise<string> {
  const profile = await db.tenantProfile.findFirst({
    where: { tenantId },
    select: { defaultLocale: true },
  });
  return profile?.defaultLocale ?? DEFAULT_LOCALE;
}

async function languageList(
  db: TenantDb,
  tenantId: string,
): Promise<Schemas['TenantLanguageList']> {
  const defaultLocale = await workspaceDefaultLocale(db, tenantId);
  const rows = await db.tenantLanguage.findMany({
    where: { tenantId, isApproved: true },
    select: { locale: true, approvedAt: true },
  });
  const enabled = new Map(rows.map((r) => [r.locale, r.approvedAt]));
  const data: Schemas['TenantLanguage'][] = PLATFORM_LANGUAGES.map((lang) => {
    const isDefault = lang.locale === defaultLocale;
    const at = enabled.get(lang.locale);
    return {
      locale: lang.locale,
      english_name: lang.englishName,
      eighth_schedule: lang.eighthSchedule,
      platform_status: lang.status,
      // The default is always usable, even before any row exists (a workspace created before M35).
      enabled: lang.status === 'APPROVED' && (isDefault || enabled.has(lang.locale)),
      is_default: isDefault,
      enabled_at: at ? at.toISOString() : null,
    };
  });
  return { default_locale: defaultLocale, data };
}

/** The path segment as a known platform locale, else 404 (an unknown tag is not a resource). */
function localeParam(raw: string | undefined): string {
  const locale = raw ? normalizeLocale(decodeURIComponent(raw)) : null;
  if (!locale || !PLATFORM_LANGUAGES.some((l) => l.locale === locale)) throw notFound();
  return locale;
}

export function createLanguageRoutes(deps: { now: () => Date }): RouteDefinition[] {
  const list = defineRoute({
    method: 'GET',
    path: '/api/v1/tenant/languages',
    auth: 'tenant',
    permission: { action: 'read', module: 'tenant_admin' },
    handler: async ({ ctx }) => ({
      body: await withTenant(ctx.db, (db) => languageList(db, ctx.tenantId)),
    }),
  });

  const enable = defineRoute({
    method: 'PUT',
    path: '/api/v1/tenant/languages/:locale',
    auth: 'tenant',
    permission: { action: 'manage', module: 'tenant_admin' },
    handler: async ({ ctx, params }) => {
      const locale = localeParam(params.locale);
      if (!isPlatformApproved(locale)) {
        throw new HttpError(
          409,
          'language_not_available',
          'This language is not yet available on the platform',
        );
      }
      const body = await withTenant(ctx.db, async (db) => {
        const existing = await db.tenantLanguage.findFirst({
          where: { tenantId: ctx.tenantId, locale },
          select: { id: true, isApproved: true },
        });
        if (!existing?.isApproved) {
          const data = { isApproved: true, approvedById: ctx.userId, approvedAt: deps.now() };
          if (existing) {
            await db.tenantLanguage.updateMany({
              where: { id: existing.id, tenantId: ctx.tenantId },
              data,
            });
          } else {
            await db.tenantLanguage.create({ data: { tenantId: ctx.tenantId, locale, ...data } });
          }
          await auditLanguage(db, ctx, 'tenant_language.enabled', locale);
        }
        return languageList(db, ctx.tenantId);
      });
      return { body };
    },
  });

  const disable = defineRoute({
    method: 'DELETE',
    path: '/api/v1/tenant/languages/:locale',
    auth: 'tenant',
    permission: { action: 'manage', module: 'tenant_admin' },
    handler: async ({ ctx, params }) => {
      const locale = localeParam(params.locale);
      const body = await withTenant(ctx.db, async (db) => {
        if ((await workspaceDefaultLocale(db, ctx.tenantId)) === locale) {
          throw new HttpError(
            409,
            'default_language',
            'The workspace default language cannot be disabled',
          );
        }
        const removed = await db.tenantLanguage.deleteMany({
          where: { tenantId: ctx.tenantId, locale },
        });
        if (removed.count > 0) await auditLanguage(db, ctx, 'tenant_language.disabled', locale);
        return languageList(db, ctx.tenantId);
      });
      return { body };
    },
  });

  return [list, enable, disable];
}

async function auditLanguage(
  db: TenantDb,
  ctx: TenantRequestContext,
  action: string,
  locale: string,
): Promise<void> {
  await writeAuditEvent(db, ctx.db, {
    action,
    targetType: 'tenant_language',
    metadata: { locale },
  });
}
