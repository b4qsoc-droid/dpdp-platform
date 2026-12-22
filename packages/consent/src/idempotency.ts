import type { LookupHasher } from '@dpdp/crypto';

/** Same pattern as the `Idempotency-Key` header in docs/openapi.yaml. No ":" so fields cannot collide. */
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Value stored in consent_events.idempotency_key (and hashed into the subject's chain).
 * HMAC-SHA-256(LOOKUP_HMAC_KEY, "consent-idem:" + application_id + ":" + header_key + ":" + purpose_version_id)
 * via the shared LookupHasher. The raw client string is never stored.
 * One request with N decisions gives N distinct values, one per purpose version.
 */
export function consentIdempotencyHash(
  hasher: LookupHasher,
  input: { applicationId: string; headerKey: string; purposeVersionId: string },
): string {
  if (!IDEMPOTENCY_KEY_PATTERN.test(input.headerKey)) throw new Error('invalid idempotency key');
  if (!UUID.test(input.applicationId) || !UUID.test(input.purposeVersionId)) {
    throw new Error('applicationId and purposeVersionId must be UUIDs');
  }
  // LookupHasher.hash(purpose, value) is HMAC(key, `${purpose}\0${value}`): the "consent-idem"
  // domain prefix keeps these hashes unjoinable with other lookup hashes.
  return hasher.hash(
    'consent-idem',
    `${input.applicationId.toLowerCase()}:${input.headerKey}:${input.purposeVersionId.toLowerCase()}`,
  );
}
