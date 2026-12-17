/**
 * Master-key (key-encryption-key) providers for envelope encryption.
 *
 * - LocalKeyProvider: master keys from environment variables. Development, CI and staging
 *   with synthetic data only.
 * - KmsKeyProvider: delegates wrap/unwrap to a KMS through the KmsClient interface, so
 *   master keys never leave the KMS. Production must use this. A concrete adapter
 *   (e.g. AWS KMS Encrypt/Decrypt in ap-south-1) is NOT implemented yet; it is a deployment task.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export interface KeyProvider {
  /** Key id used for new encryptions. */
  readonly activeKeyId: string;
  wrapKey(dataKey: Buffer): Promise<{ keyId: string; wrappedKey: Buffer }>;
  unwrapKey(keyId: string, wrappedKey: Buffer): Promise<Buffer>;
}

export class KeyConfigError extends Error {
  override readonly name = 'KeyConfigError';
}

const IV_BYTES = 12;
const TAG_BYTES = 16;

function kekAad(keyId: string): Buffer {
  return Buffer.from(`dpdp:dek:v1:${keyId}`, 'utf8');
}

/** Wraps data keys with AES-256-GCM under locally held master keys. */
export class LocalKeyProvider implements KeyProvider {
  readonly activeKeyId: string;
  private readonly keys: ReadonlyMap<string, Buffer>;

  constructor(keys: ReadonlyMap<string, Buffer>, activeKeyId: string) {
    for (const [id, key] of keys) {
      if (key.length !== 32) throw new KeyConfigError(`Master key "${id}" must be 32 bytes`);
    }
    if (!keys.has(activeKeyId))
      throw new KeyConfigError(`Active master key "${activeKeyId}" is not configured`);
    this.keys = keys;
    this.activeKeyId = activeKeyId;
  }

  /**
   * Reads ENCRYPTION_MASTER_KEY_V<n> (base64, 32 bytes) for every n present and
   * ENCRYPTION_ACTIVE_KEY_VERSION. Key ids are "local-v<n>".
   */
  static fromEnv(env: Record<string, string | undefined> = process.env): LocalKeyProvider {
    if (env.NODE_ENV === 'production' && env.ALLOW_LOCAL_MASTER_KEY !== 'true') {
      throw new KeyConfigError('LocalKeyProvider is not allowed in production; configure KMS');
    }
    const keys = new Map<string, Buffer>();
    for (const [name, value] of Object.entries(env)) {
      const match = /^ENCRYPTION_MASTER_KEY_V(\d+)$/.exec(name);
      if (!match || !value) continue;
      const key = Buffer.from(value, 'base64');
      if (key.length !== 32) throw new KeyConfigError(`${name} must be base64 of exactly 32 bytes`);
      keys.set(`local-v${Number(match[1])}`, key);
    }
    const active = env.ENCRYPTION_ACTIVE_KEY_VERSION;
    if (!active || !/^\d+$/.test(active))
      throw new KeyConfigError('ENCRYPTION_ACTIVE_KEY_VERSION must be set');
    return new LocalKeyProvider(keys, `local-v${Number(active)}`);
  }

  async wrapKey(dataKey: Buffer): Promise<{ keyId: string; wrappedKey: Buffer }> {
    const kek = this.keys.get(this.activeKeyId)!;
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', kek, iv, { authTagLength: TAG_BYTES });
    cipher.setAAD(kekAad(this.activeKeyId));
    const wrapped = Buffer.concat([cipher.update(dataKey), cipher.final()]);
    return {
      keyId: this.activeKeyId,
      wrappedKey: Buffer.concat([iv, cipher.getAuthTag(), wrapped]),
    };
  }

  async unwrapKey(keyId: string, wrappedKey: Buffer): Promise<Buffer> {
    const kek = this.keys.get(keyId);
    if (!kek) throw new KeyConfigError(`Unknown master key "${keyId}"`);
    if (wrappedKey.length <= IV_BYTES + TAG_BYTES)
      throw new KeyConfigError('Wrapped key too short');
    const iv = wrappedKey.subarray(0, IV_BYTES);
    const tag = wrappedKey.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
    const body = wrappedKey.subarray(IV_BYTES + TAG_BYTES);
    const decipher = createDecipheriv('aes-256-gcm', kek, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(kekAad(keyId));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]);
  }
}

/** Minimal KMS surface. Implement it with the cloud provider SDK in deployment code. */
export interface KmsClient {
  encrypt(input: {
    keyId: string;
    plaintext: Buffer;
    context: Record<string, string>;
  }): Promise<Buffer>;
  decrypt(input: {
    keyId: string;
    ciphertext: Buffer;
    context: Record<string, string>;
  }): Promise<Buffer>;
}

/** Wraps data keys with a KMS key. The master key never leaves the KMS. */
export class KmsKeyProvider implements KeyProvider {
  constructor(
    private readonly kms: KmsClient,
    readonly activeKeyId: string,
  ) {
    if (!activeKeyId) throw new KeyConfigError('A KMS key id is required');
  }

  async wrapKey(dataKey: Buffer): Promise<{ keyId: string; wrappedKey: Buffer }> {
    const wrappedKey = await this.kms.encrypt({
      keyId: this.activeKeyId,
      plaintext: dataKey,
      context: { purpose: 'dpdp-dek-v1' },
    });
    return { keyId: this.activeKeyId, wrappedKey };
  }

  async unwrapKey(keyId: string, wrappedKey: Buffer): Promise<Buffer> {
    return this.kms.decrypt({ keyId, ciphertext: wrappedKey, context: { purpose: 'dpdp-dek-v1' } });
  }
}
