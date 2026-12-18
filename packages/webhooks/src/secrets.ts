import { envelopeKeyId, type EnvelopeCipher } from '@dpdp/crypto';
import type { TenantDb } from '@dpdp/database';

/** AAD context for the credential's ciphertext (CLAUDE.md: `<tenantId>:<table>.<column>`). */
export const secretContext = (tenantId: string) => `${tenantId}:encrypted_credentials.ciphertext`;

/** Stores a signing secret envelope-encrypted. The plaintext is returned to the caller once and never kept. */
export async function storeSigningSecret(
  db: TenantDb,
  cipher: EnvelopeCipher,
  input: { tenantId: string; plaintext: string; userId: string },
): Promise<string> {
  const ciphertext = await cipher.encrypt(input.plaintext, secretContext(input.tenantId));
  const keyVersion = Number(/(\d+)$/.exec(envelopeKeyId(ciphertext))?.[1] ?? 1);
  const row = await db.encryptedCredential.create({
    data: {
      tenantId: input.tenantId,
      purpose: 'WEBHOOK_SIGNING_SECRET',
      ciphertext: new Uint8Array(ciphertext),
      keyVersion,
      createdById: input.userId,
    },
    select: { id: true },
  });
  return row.id;
}

/** Decrypts a stored signing secret. Null when it is missing or revoked. */
export async function readSigningSecret(
  db: TenantDb,
  cipher: EnvelopeCipher,
  tenantId: string,
  credentialId: string,
): Promise<string | null> {
  const row = await db.encryptedCredential.findFirst({
    where: { id: credentialId, tenantId, purpose: 'WEBHOOK_SIGNING_SECRET', revokedAt: null },
    select: { ciphertext: true },
  });
  return row ? cipher.decryptToString(row.ciphertext, secretContext(tenantId)) : null;
}
