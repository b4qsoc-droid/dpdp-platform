/**
 * One-off, idempotent: seals privacy-centre contact columns in tenant_profiles that still hold plain text
 * (rows saved before the settings module sealed them). Sealed values and empty columns are left alone, so
 * a second run changes nothing. Prints counts only, never a value.
 *
 *   pnpm --filter @dpdp/privacy run reseal-contacts -- --confirm
 *
 * Connects as the schema owner, like seed-reference (REFERENCE_DATABASE_URL or DATABASE_MIGRATION_URL).
 */
import { pathToFileURL } from 'node:url';
import { EnvelopeCipher, LocalKeyProvider } from '@dpdp/crypto';
import { createOwnerClient, loadRootEnv, type OwnerClient } from '@dpdp/database/test-support';
import { seal } from '../src/case-support.js';

const COLUMNS = [
  ['privacyContactName', 'tenant_profiles.privacy_contact_name'],
  ['privacyContactEmail', 'tenant_profiles.privacy_contact_email'],
  ['privacyContactAddress', 'tenant_profiles.privacy_contact_address'],
  ['grievanceOfficerName', 'tenant_profiles.grievance_officer_name'],
  ['grievanceOfficerEmail', 'tenant_profiles.grievance_officer_email'],
] as const;

export async function resealContacts(owner: OwnerClient, cipher: EnvelopeCipher) {
  let profiles = 0;
  let columns = 0;
  const rows = await owner.tenantProfile.findMany();
  for (const row of rows) {
    const data: Record<string, string | null> = {};
    for (const [field, col] of COLUMNS) {
      const v = row[field];
      if (v && !v.startsWith('enc1:')) {
        data[field] = await seal(cipher, row.tenantId, col, v);
        columns++;
      }
    }
    if (Object.keys(data).length) {
      await owner.tenantProfile.update({ where: { id: row.id }, data });
      profiles++;
    }
  }
  return { profiles, columns };
}

async function main() {
  loadRootEnv();
  if (!process.argv.includes('--confirm')) {
    throw new Error('usage: reseal-contacts --confirm (seals plain-text contact columns, once)');
  }
  const url = process.env.REFERENCE_DATABASE_URL ?? process.env.DATABASE_MIGRATION_URL;
  if (!url) throw new Error('set REFERENCE_DATABASE_URL or DATABASE_MIGRATION_URL');
  const owner = createOwnerClient(url);
  try {
    const r = await resealContacts(owner, new EnvelopeCipher(LocalKeyProvider.fromEnv()));
    console.log(`sealed ${r.columns} column(s) in ${r.profiles} profile(s)`);
  } finally {
    await owner.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'reseal failed');
    process.exit(1);
  });
}
