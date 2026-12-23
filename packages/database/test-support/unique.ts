import { randomInt } from 'node:crypto';

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

/** Length of {@link auditSafeSuffix}: 26^8 (about 2 * 10^11) values, so test runs do not collide. */
export const AUDIT_SAFE_SUFFIX_LENGTH = 8;

/**
 * A unique suffix for test values that can reach audit metadata: plan codes, framework codes, catalogue
 * and agreement versions. It is 8 lower-case letters a-z drawn with crypto.randomInt.
 *
 * Do not use random hex for these. assertSafeAuditMetadata (packages/database/src/audit.ts) rejects any
 * string with 7 or more consecutive digits (it could be a phone or ID number). 8 hex characters contain
 * such a run about 5% of the time (2 * 0.625^7 - 0.625^8), and the request then fails with a 500
 * AuditMetadataError. A suffix with no digits can never trip that rule.
 */
export function auditSafeSuffix(): string {
  let out = '';
  for (let i = 0; i < AUDIT_SAFE_SUFFIX_LENGTH; i++) out += LETTERS[randomInt(LETTERS.length)];
  return out;
}
