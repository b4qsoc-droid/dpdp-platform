/** The workspace's notice-locale settings (M35 contract, docs/ARCHITECTURE.md §5.13), read inside withTenant. */
import type { TenantDb } from '@dpdp/database';
import { DEFAULT_LOCALE, type TenantLocaleSettings } from '@dpdp/i18n';

export async function tenantLocaleSettings(
  db: TenantDb,
  tenantId: string,
): Promise<TenantLocaleSettings> {
  const [profile, enabled] = await Promise.all([
    db.tenantProfile.findFirst({ where: { tenantId }, select: { defaultLocale: true } }),
    db.tenantLanguage.findMany({ where: { tenantId, isApproved: true }, select: { locale: true } }),
  ]);
  return {
    defaultLocale: profile?.defaultLocale ?? DEFAULT_LOCALE,
    enabledLocales: enabled.map((r) => r.locale),
  };
}
