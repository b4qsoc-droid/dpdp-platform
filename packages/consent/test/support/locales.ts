import { PLATFORM_LANGUAGES } from '@dpdp/i18n';
import type { OwnerClient } from '@dpdp/database/test-support';

/**
 * Phase 1 approves English only, so no other notice language can be published for real. These tests
 * simulate the platform approving a language later (a reviewed code change in packages/i18n) by
 * flipping its status in this test process only.
 */
export function approveLanguagesForTest(...locales: string[]) {
  for (const l of PLATFORM_LANGUAGES) {
    if (locales.includes(l.locale)) (l as { status: string }).status = 'APPROVED';
  }
}

/** The tenant enables a language (what PUT /tenant/languages/{locale} stores). */
export async function enableLanguagesForTest(
  owner: OwnerClient,
  tenantId: string,
  approvedById: string,
  locales: string[],
) {
  for (const locale of locales) {
    await owner.tenantLanguage.create({
      data: { tenantId, locale, isApproved: true, approvedById, approvedAt: new Date() },
    });
  }
}
