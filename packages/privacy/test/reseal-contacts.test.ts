import { EnvelopeCipher, LocalKeyProvider } from '@dpdp/crypto';
import { seedTenant, seedUser, type OwnerClient } from '@dpdp/database/test-support';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ownerClient } from '../../auth/test/support/helpers.js';
import { openContact } from '../src/settings.js';
import { resealContacts } from '../scripts/reseal-contacts.js';

let owner: OwnerClient;
beforeAll(() => {
  owner = ownerClient();
});
afterAll(() => owner.$disconnect());

describe('reseal-contacts', () => {
  it('seals plain-text contact columns once and leaves sealed or empty ones alone', async () => {
    const cipher = new EnvelopeCipher(LocalKeyProvider.fromEnv());
    const user = await seedUser(owner);
    const { id: tenantId } = await seedTenant(owner, user.id);
    await owner.tenantProfile.create({
      data: {
        tenantId,
        legalName: 'Synthetic Co',
        privacyContactName: 'Plain Contact',
        privacyContactEmail: 'plain@example.test',
      },
    });

    const first = await resealContacts(owner, cipher);
    expect(first.columns).toBeGreaterThanOrEqual(2);
    const row = await owner.tenantProfile.findUniqueOrThrow({ where: { tenantId } });
    expect(row.privacyContactName).toMatch(/^enc1:/);
    expect(row.privacyContactEmail).toMatch(/^enc1:/);
    expect(row.privacyContactAddress).toBeNull();
    expect(JSON.stringify(row)).not.toContain('plain@example.test');
    const c = await openContact(cipher, tenantId, row);
    expect([c.name, c.email]).toEqual(['Plain Contact', 'plain@example.test']);

    // Second run: nothing left to seal, stored bytes unchanged.
    expect(await resealContacts(owner, cipher)).toEqual({ profiles: 0, columns: 0 });
    const again = await owner.tenantProfile.findUniqueOrThrow({ where: { tenantId } });
    expect(again.privacyContactName).toBe(row.privacyContactName);
  });
});
