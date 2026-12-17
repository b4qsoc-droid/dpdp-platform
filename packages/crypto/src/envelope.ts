/**
 * Envelope encryption (AES-256-GCM) with a fresh data key per record.
 *
 *   data key (DEK, 32 random bytes) --AES-256-GCM--> ciphertext
 *   DEK --wrapped by master key (KEK) via KeyProvider--> wrapped DEK
 *
 * Envelope format v1 (binary, stored in *_enc bytea columns):
 *   [0]      0xD9 magic
 *   [1]      0x01 format version
 *   [2]      L = key id length (1..255)
 *   [3..]    key id (UTF-8), e.g. "local-v1" or a KMS key ARN alias
 *   [..+2]   W = wrapped DEK length (uint16 big-endian)
 *   [..+W]   wrapped DEK (format owned by the KeyProvider)
 *   [..+12]  IV
 *   [..+16]  GCM auth tag
 *   [..]     ciphertext
 *
 * The data AAD is "dpdp:data:v1:" + context. The context binds a ciphertext to where it
 * belongs (e.g. "<tenantId>:privacy_requests.requester_email_enc"), so it cannot be copied
 * to another tenant, table or column. The key id lives in the envelope, so master keys can
 * rotate: rewrap() re-wraps only the DEK and leaves the ciphertext untouched.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { KeyProvider } from './key-provider.js';

const MAGIC = 0xd9;
const FORMAT_V1 = 0x01;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const DEK_BYTES = 32;

export class EnvelopeError extends Error {
  override readonly name = 'EnvelopeError';
}

interface ParsedEnvelope {
  keyId: string;
  wrappedKey: Buffer;
  iv: Buffer;
  tag: Buffer;
  ciphertext: Buffer;
}

function dataAad(context: string): Buffer {
  if (!context || context.length > 512) {
    throw new EnvelopeError('An encryption context (1..512 chars) is required');
  }
  return Buffer.from(`dpdp:data:v1:${context}`, 'utf8');
}

function serialize(
  keyId: string,
  wrappedKey: Buffer,
  iv: Buffer,
  tag: Buffer,
  ciphertext: Buffer,
): Buffer {
  const keyIdBytes = Buffer.from(keyId, 'utf8');
  if (keyIdBytes.length < 1 || keyIdBytes.length > 255)
    throw new EnvelopeError('Invalid key id length');
  if (wrappedKey.length > 0xffff) throw new EnvelopeError('Wrapped key too long');
  const header = Buffer.alloc(3);
  header[0] = MAGIC;
  header[1] = FORMAT_V1;
  header[2] = keyIdBytes.length;
  const wrappedLen = Buffer.alloc(2);
  wrappedLen.writeUInt16BE(wrappedKey.length, 0);
  return Buffer.concat([header, keyIdBytes, wrappedLen, wrappedKey, iv, tag, ciphertext]);
}

function parse(envelope: Uint8Array): ParsedEnvelope {
  const buf = Buffer.from(envelope.buffer, envelope.byteOffset, envelope.byteLength);
  if (buf.length < 3 || buf[0] !== MAGIC) throw new EnvelopeError('Not a DPDP envelope');
  if (buf[1] !== FORMAT_V1) throw new EnvelopeError(`Unsupported envelope version ${buf[1]}`);
  const keyIdLen = buf[2]!;
  let offset = 3;
  const need = (n: number): void => {
    if (offset + n > buf.length) throw new EnvelopeError('Truncated envelope');
  };
  need(keyIdLen);
  const keyId = buf.subarray(offset, offset + keyIdLen).toString('utf8');
  offset += keyIdLen;
  need(2);
  const wrappedLen = buf.readUInt16BE(offset);
  offset += 2;
  need(wrappedLen);
  const wrappedKey = buf.subarray(offset, offset + wrappedLen);
  offset += wrappedLen;
  need(IV_BYTES + TAG_BYTES);
  const iv = buf.subarray(offset, offset + IV_BYTES);
  offset += IV_BYTES;
  const tag = buf.subarray(offset, offset + TAG_BYTES);
  offset += TAG_BYTES;
  const ciphertext = buf.subarray(offset);
  return { keyId, wrappedKey, iv, tag, ciphertext };
}

export class EnvelopeCipher {
  constructor(private readonly keys: KeyProvider) {}

  /** Encrypts plaintext under a new random data key wrapped by the active master key. */
  async encrypt(plaintext: string | Uint8Array, context: string): Promise<Buffer> {
    const aad = dataAad(context);
    const dek = randomBytes(DEK_BYTES);
    try {
      const { keyId, wrappedKey } = await this.keys.wrapKey(dek);
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv('aes-256-gcm', dek, iv, { authTagLength: TAG_BYTES });
      cipher.setAAD(aad);
      const data =
        typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf8') : Buffer.from(plaintext);
      const ciphertext = Buffer.concat([cipher.update(data), cipher.final()]);
      return serialize(keyId, wrappedKey, iv, cipher.getAuthTag(), ciphertext);
    } finally {
      dek.fill(0);
    }
  }

  /** Decrypts and authenticates. Throws EnvelopeError on any tampering or wrong context. */
  async decrypt(envelope: Uint8Array, context: string): Promise<Buffer> {
    const aad = dataAad(context);
    const parsed = parse(envelope);
    const dek = await this.unwrap(parsed);
    try {
      const decipher = createDecipheriv('aes-256-gcm', dek, parsed.iv, {
        authTagLength: TAG_BYTES,
      });
      decipher.setAAD(aad);
      decipher.setAuthTag(parsed.tag);
      return Buffer.concat([decipher.update(parsed.ciphertext), decipher.final()]);
    } catch {
      throw new EnvelopeError('Decryption failed: ciphertext, tag or context does not match');
    } finally {
      dek.fill(0);
    }
  }

  async decryptToString(envelope: Uint8Array, context: string): Promise<string> {
    return (await this.decrypt(envelope, context)).toString('utf8');
  }

  /**
   * Key rotation: re-wraps the data key under the active master key. The ciphertext body is
   * unchanged. Returns the input unchanged if it already uses the active key.
   */
  async rewrap(envelope: Uint8Array): Promise<Buffer> {
    const parsed = parse(envelope);
    if (parsed.keyId === this.keys.activeKeyId) return Buffer.from(envelope);
    const dek = await this.unwrap(parsed);
    try {
      const { keyId, wrappedKey } = await this.keys.wrapKey(dek);
      return serialize(keyId, wrappedKey, parsed.iv, parsed.tag, parsed.ciphertext);
    } finally {
      dek.fill(0);
    }
  }

  private async unwrap(parsed: ParsedEnvelope): Promise<Buffer> {
    try {
      const dek = await this.keys.unwrapKey(parsed.keyId, parsed.wrappedKey);
      if (dek.length !== DEK_BYTES) throw new Error('bad data key length');
      return dek;
    } catch (err) {
      if (err instanceof EnvelopeError) throw err;
      throw new EnvelopeError(`Cannot unwrap data key (key id "${parsed.keyId}")`);
    }
  }
}

/** Key id an envelope was wrapped with, without decrypting it. Used by rotation jobs. */
export function envelopeKeyId(envelope: Uint8Array): string {
  return parse(envelope).keyId;
}
