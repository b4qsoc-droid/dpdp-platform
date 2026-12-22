import { randomBytes, randomUUID } from 'node:crypto';
import { LookupHasher } from '@dpdp/crypto';
import { describe, expect, it } from 'vitest';
import { consentIdempotencyHash } from '../src/index.js';

const hasher = new LookupHasher(randomBytes(32));
const base = {
  applicationId: randomUUID(),
  headerKey: 'retry-key_0001',
  purposeVersionId: randomUUID(),
};

describe('consentIdempotencyHash', () => {
  it('is deterministic for the same input', () => {
    expect(consentIdempotencyHash(hasher, base)).toBe(consentIdempotencyHash(hasher, { ...base }));
  });

  it('differs per application, purpose version, header key and HMAC key', () => {
    const h = consentIdempotencyHash(hasher, base);
    expect(consentIdempotencyHash(hasher, { ...base, applicationId: randomUUID() })).not.toBe(h);
    expect(consentIdempotencyHash(hasher, { ...base, purposeVersionId: randomUUID() })).not.toBe(h);
    expect(consentIdempotencyHash(hasher, { ...base, headerKey: 'retry-key_0002' })).not.toBe(h);
    expect(consentIdempotencyHash(new LookupHasher(randomBytes(32)), base)).not.toBe(h);
  });

  it('never contains the raw key and is a 64-char hex digest', () => {
    const h = consentIdempotencyHash(hasher, base);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).not.toContain(base.headerKey);
  });

  it('is case-insensitive for UUIDs only', () => {
    const upper = { ...base, applicationId: base.applicationId.toUpperCase() };
    expect(consentIdempotencyHash(hasher, upper)).toBe(consentIdempotencyHash(hasher, base));
  });

  it('rejects keys outside the header pattern and non-UUID ids', () => {
    for (const headerKey of ['short', 'has space 123', 'a:b:c:d:e:f:g:h', 'x'.repeat(129), '']) {
      expect(() => consentIdempotencyHash(hasher, { ...base, headerKey })).toThrow();
    }
    expect(() => consentIdempotencyHash(hasher, { ...base, applicationId: 'nope' })).toThrow();
  });
});
