/**
 * Lookup hashes, opaque tokens and API-key material. Node crypto only.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export class LookupHasher {
  private readonly key: Buffer;

  constructor(key: Buffer) {
    if (key.length < 32) throw new Error('LOOKUP_HMAC_KEY must be at least 32 bytes');
    this.key = key;
  }

  static fromEnv(env: Record<string, string | undefined> = process.env): LookupHasher {
    const value = env.LOOKUP_HMAC_KEY;
    if (!value) throw new Error('LOOKUP_HMAC_KEY is not set');
    return new LookupHasher(Buffer.from(value, 'base64'));
  }

  /**
   * Pseudonymous, deterministic lookup hash for a personal identifier.
   * `purpose` separates domains: the same email gives different hashes for
   * "email" and "subject:customer_id", so hashes cannot be joined across uses.
   */
  hash(purpose: string, value: string): string {
    if (!purpose) throw new Error('purpose is required');
    return createHmac('sha256', this.key).update(`${purpose}\u0000${value}`, 'utf8').digest('hex');
  }

  hashEmail(email: string): string {
    return this.hash('email', normaliseEmail(email));
  }
}

export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function sha256Hex(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

/** URL-safe random token (default 32 bytes = 256 bits). */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** Constant-time comparison of two hex/ASCII strings. */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/**
 * HMAC-SHA-256 of `data` under a secret the caller holds, as raw bytes. For signatures made by someone
 * else with a shared secret (the subject token of POST /consent/withdraw). Compare results with
 * `safeEqual`. For lookup hashes of personal identifiers use LookupHasher, which owns its key.
 */
export function hmacSha256(secret: string | Uint8Array, data: string): Buffer {
  return createHmac('sha256', secret).update(data, 'utf8').digest();
}

// ---- Server API keys ----------------------------------------------------------
// Format: dpdp_<env>_<prefix>_<secret>; env = live|test, prefix = 16 hex, secret = 64 hex.
// Only HMAC(secret) is stored. The prefix is a public lookup handle.

export type ApiKeyEnvironment = 'live' | 'test';
const API_KEY_RE = /^dpdp_(live|test)_([0-9a-f]{16})_([0-9a-f]{64})$/;

export interface GeneratedApiKey {
  /** Shown to the user exactly once. */
  plaintext: string;
  prefix: string;
  environment: ApiKeyEnvironment;
  secretHash: string;
}

export function generateApiKey(
  environment: ApiKeyEnvironment,
  hasher: LookupHasher,
): GeneratedApiKey {
  const prefix = randomBytes(8).toString('hex');
  const secret = randomBytes(32).toString('hex');
  return {
    plaintext: `dpdp_${environment}_${prefix}_${secret}`,
    prefix,
    environment,
    secretHash: hasher.hash('api_key_secret', secret),
  };
}

export function parseApiKey(
  raw: string,
): { environment: ApiKeyEnvironment; prefix: string; secret: string } | null {
  const match = API_KEY_RE.exec(raw.trim());
  if (!match) return null;
  return { environment: match[1] as ApiKeyEnvironment, prefix: match[2]!, secret: match[3]! };
}

export function verifyApiKeySecret(
  secret: string,
  storedHash: string,
  hasher: LookupHasher,
): boolean {
  return safeEqual(hasher.hash('api_key_secret', secret), storedHash);
}
