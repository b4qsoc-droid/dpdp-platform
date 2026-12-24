/**
 * Redaction for log fields. Two independent layers, because either alone has gaps:
 *
 *  1. By KEY NAME: a field called `authorization`, `cookie`, `password`, `token`, `api_key`, `secret_access_key`,
 *     `email`, ... never reaches the log, whatever its value looks like.
 *  2. By VALUE SHAPE: strings are scanned for email addresses, bearer/basic credentials, JWTs, our API
 *     key format, AWS access key ids, credentials inside URLs, signed-URL query parameters (and the
 *     password, token, code, otp, secret and email parameters of any URL), and long
 *     hex / base64 strings that look like key material. This catches a secret that ended up in a
 *     message, an error text or a field with an innocent name.
 *
 * Over-redaction is the safe failure: a redacted id is an inconvenience, a leaked key is an incident.
 * Library error messages are never logged at all (see `errorFields`): they routinely quote input.
 */

export const REDACTED = '[redacted]';

export type LogValue =
  string | number | boolean | null | undefined | LogValue[] | { [key: string]: LogValue };

/** Keys are compared lower-case with every non-alphanumeric character removed (`Set-Cookie` -> `setcookie`). */
const normalise = (key: string): string => key.toLowerCase().replace(/[^a-z0-9]/g, '');

/** A key containing any of these fragments is redacted. */
const SENSITIVE_FRAGMENTS = [
  'authorization',
  'cookie',
  'password',
  'passwd',
  'passphrase',
  'secret',
  'token',
  'apikey',
  'sitekey',
  'accesskey',
  'privatekey',
  'masterkey',
  'encryptionkey',
  'hmackey',
  'signingkey',
  'credential',
  'signature',
  'csrf',
  'xamz',
  'sessionid',
  'otp',
  'email',
  'phone',
  'mobile',
  'fullname',
  'firstname',
  'lastname',
  'username',
  'displayname',
  'address',
  'aadhaar',
  'birth',
  'ssn',
] as const;

/** Short keys that would over-match as fragments (`ip` is in `description`) are matched exactly. */
const SENSITIVE_EXACT = new Set(['ip', 'ua', 'useragent', 'dob', 'pan', 'bearer', 'key', 'auth']);

export function isSensitiveKey(key: string): boolean {
  const k = normalise(key);
  if (k === '') return false;
  if (SENSITIVE_EXACT.has(k)) return true;
  return SENSITIVE_FRAGMENTS.some((f) => k.includes(f));
}

const EMAIL = /[^\s@<>"'()[\],;:]+@[^\s@<>"'()[\],;:]+\.[^\s@<>"'()[\],;:]+/g;
const AUTH_HEADER = /\b(Bearer|Basic|Digest|Negotiate)\s+[A-Za-z0-9._~+/=-]{6,}/gi;
const JWT = /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g;
// dpdp_<live|test>_<16 hex prefix>_<64 hex secret>: the whole key, including the public prefix.
const PLATFORM_API_KEY = /\bdpdp_(?:live|test)_[0-9a-f]{16}_[0-9a-f]{64}\b/gi;
const SITE_KEY = /\bdpdp_site_[A-Za-z0-9_-]{16,}\b/g;
const AWS_ACCESS_KEY_ID = /\b(?:AKIA|ASIA|AGPA|AIDA|AROA)[0-9A-Z]{16}\b/g;
const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]*:[^\s/@]+@/gi;
// Signed-URL parameters, and credentials, one-time codes and addresses in any URL (an email in a query
// string is percent-encoded, so the EMAIL shape below would miss it).
const SIGNED_QUERY =
  /([?&](?:x-amz-[a-z-]+|signature|sig|token|access[_-]?token|api[_-]?key|key|secret|password|code|otp|email)=)[^&\s"']+/gi;
const COOKIE_PAIR = /\b([A-Za-z0-9_.-]*(?:session|token|auth)[A-Za-z0-9_.-]*)=([^;\s"']{6,})/gi;
const LONG_HEX = /\b[0-9a-f]{40,}\b/gi;
const LONG_BASE64 = /[A-Za-z0-9+/_-]{43,}={0,2}/g;

const looksLikeKeyMaterial = (s: string): boolean =>
  /[a-z]/.test(s) && /[A-Z]/.test(s) && /\d/.test(s);

export function redactString(input: string): string {
  let s = input.length > 4000 ? `${input.slice(0, 4000)}...[truncated]` : input;
  s = s.replace(URL_CREDENTIALS, `$1${REDACTED}@`);
  s = s.replace(SIGNED_QUERY, `$1${REDACTED}`);
  s = s.replace(AUTH_HEADER, `$1 ${REDACTED}`);
  s = s.replace(JWT, REDACTED);
  s = s.replace(PLATFORM_API_KEY, REDACTED);
  s = s.replace(SITE_KEY, REDACTED);
  s = s.replace(AWS_ACCESS_KEY_ID, REDACTED);
  s = s.replace(COOKIE_PAIR, `$1=${REDACTED}`);
  s = s.replace(EMAIL, REDACTED);
  s = s.replace(LONG_HEX, REDACTED);
  s = s.replace(LONG_BASE64, (m) => (looksLikeKeyMaterial(m) ? REDACTED : m));
  return s;
}

const MAX_DEPTH = 5;
const MAX_ITEMS = 50;

export function redactValue(value: unknown, depth = 0): LogValue {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) return errorFields(value);
  if (depth >= MAX_DEPTH) return '[truncated]';
  if (Array.isArray(value)) return value.slice(0, MAX_ITEMS).map((v) => redactValue(v, depth + 1));
  if (value instanceof Headers) return redactValue(Object.fromEntries(value.entries()), depth);
  if (typeof value === 'object') {
    const out: Record<string, LogValue> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, MAX_ITEMS)) {
      out[k] = isSensitiveKey(k) ? REDACTED : redactValue(v, depth + 1);
    }
    return out;
  }
  return '[unserialisable]';
}

/**
 * What may be logged about an error: its class and a short machine code, never its message or stack
 * (libraries put input values, addresses and connection strings into both).
 */
export function errorFields(error: unknown): { error_name: string; error_code?: string } {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return {
      error_name: error.name,
      ...(typeof code === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(code)
        ? { error_code: code }
        : {}),
    };
  }
  return { error_name: typeof error };
}
