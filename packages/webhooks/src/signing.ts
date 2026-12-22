/**
 * Webhook signatures: `X-DPDP-Signature: v1=<hex>` where hex = HMAC-SHA-256(secret, "<timestamp>.<body>")
 * and timestamp is the value of `X-DPDP-Timestamp` (unix seconds). While a rotated secret is still
 * valid the header carries one `v1=` per secret, comma separated, newest first.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { safeEqual } from '@dpdp/crypto';

export const SIGNATURE_TOLERANCE_SECONDS = 300;

/** 32 random bytes, base64url, with a prefix so a leaked value is recognisable in a scan. */
export const generateSigningSecret = () => `whsec_${randomBytes(32).toString('base64url')}`;

export const signBody = (secret: string, timestamp: number, body: string) =>
  createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');

export const signatureHeader = (secrets: readonly string[], timestamp: number, body: string) =>
  secrets.map((s) => `v1=${signBody(s, timestamp, body)}`).join(',');

/** What a receiver does (docs/webhooks.md). Used by the tests, so the documented recipe is the tested one. */
export function verifySignature(
  secret: string,
  header: string,
  timestamp: string,
  body: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  if (!/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > SIGNATURE_TOLERANCE_SECONDS) return false;
  const expected = signBody(secret, Number(timestamp), body);
  return header
    .split(',')
    .map((part) => part.trim())
    .some((part) => part.startsWith('v1=') && safeEqual(part.slice(3), expected));
}
