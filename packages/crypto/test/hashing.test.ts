import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  LookupHasher,
  generateApiKey,
  hmacSha256,
  parseApiKey,
  randomToken,
  safeEqual,
  verifyApiKeySecret,
} from '../src/index.js';

const hasher = new LookupHasher(randomBytes(32));

describe('LookupHasher', () => {
  it('is deterministic, normalises email and never returns the input', () => {
    const a = hasher.hashEmail('  Synthetic.User@Example.INVALID ');
    const b = hasher.hashEmail('synthetic.user@example.invalid');
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toContain('synthetic');
  });

  it('separates purposes and keys', () => {
    expect(hasher.hash('email', 'x')).not.toBe(hasher.hash('subject:customer_id', 'x'));
    expect(new LookupHasher(randomBytes(32)).hash('email', 'x')).not.toBe(
      hasher.hash('email', 'x'),
    );
  });

  it('rejects short keys', () => {
    expect(() => new LookupHasher(randomBytes(16))).toThrow();
  });
});

describe('API keys', () => {
  it('generates, parses and verifies; only the hash is needed server-side', () => {
    const key = generateApiKey('test', hasher);
    expect(key.plaintext).toMatch(/^dpdp_test_[0-9a-f]{16}_[0-9a-f]{64}$/);
    const parsed = parseApiKey(key.plaintext)!;
    expect(parsed.prefix).toBe(key.prefix);
    expect(verifyApiKeySecret(parsed.secret, key.secretHash, hasher)).toBe(true);
    expect(key.secretHash).not.toContain(parsed.secret);
  });

  it('rejects malformed keys and wrong secrets', () => {
    const key = generateApiKey('live', hasher);
    expect(parseApiKey('dpdp_live_short_secret')).toBeNull();
    expect(parseApiKey(key.plaintext.replace('dpdp_live', 'dpdp_prod'))).toBeNull();
    const wrong = generateApiKey('live', hasher);
    expect(verifyApiKeySecret(parseApiKey(wrong.plaintext)!.secret, key.secretHash, hasher)).toBe(
      false,
    );
  });
});

describe('tokens', () => {
  it('produces unique URL-safe tokens and compares safely', () => {
    const t = randomToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken()).not.toBe(t);
    expect(safeEqual(t, t)).toBe(true);
    expect(safeEqual(t, `${t}x`)).toBe(false);
  });
});

describe('hmacSha256', () => {
  it('matches the RFC 4231 test case 2 vector and differs per key and message', () => {
    expect(hmacSha256('Jefe', 'what do ya want for nothing?').toString('hex')).toBe(
      '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    );
    expect(hmacSha256('Jefe', 'a').equals(hmacSha256('Jefe', 'b'))).toBe(false);
    expect(hmacSha256('Jefe', 'a').equals(hmacSha256('Jeff', 'a'))).toBe(false);
  });
});
