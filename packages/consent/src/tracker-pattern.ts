/**
 * Tracker pattern rules (M11). The web SDK applies the same rules when matching
 * (packages/web-sdk/src/match.ts): keep the two in step. No regular expressions anywhere.
 *
 * COOKIE: an exact cookie name, or a name prefix with one trailing `*`.
 * SCRIPT: `https://host[:port][/path]` or `host[:port][/path]`; matches a script URL whose host
 *         equals `host` and whose path starts with `/path` (query and fragment are ignored).
 */

export type PatternResult = { ok: true; pattern: string } | { ok: false; reason: string };

const MAX_PATTERN = 512;
/** RFC 6265 cookie-name token characters, minus `*` which is reserved for the trailing wildcard. */
const COOKIE_NAME = /^[A-Za-z0-9!#$%&'+\-.^_`|~]+$/;
const HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/;
const PATH = /^(?:\/[A-Za-z0-9\-._~%]*)*$/;
/** Cookies the SDK itself owns (the anonymous subject cookie). Never blockable, never deleted. */
export const RESERVED_COOKIE_PREFIX = 'dpdp_';

export function validateTrackerPattern(type: string, raw: string): PatternResult {
  const pattern = raw.trim();
  if (pattern.length === 0 || pattern.length > MAX_PATTERN) {
    return { ok: false, reason: `pattern must be 1-${MAX_PATTERN} characters` };
  }
  if (type === 'COOKIE') return validateCookie(pattern);
  if (type === 'SCRIPT') return validateScript(pattern);
  return { ok: false, reason: 'only COOKIE and SCRIPT trackers can be enforced' };
}

function validateCookie(pattern: string): PatternResult {
  const wildcard = pattern.endsWith('*');
  const name = wildcard ? pattern.slice(0, -1) : pattern;
  if (name.length === 0 || !COOKIE_NAME.test(name)) {
    return {
      ok: false,
      reason: 'a cookie pattern is an exact name or a name prefix with one trailing *',
    };
  }
  const lower = name.toLowerCase();
  // A wildcard such as "d*" would also match the SDK's own cookie.
  const reserved = wildcard
    ? RESERVED_COOKIE_PREFIX.startsWith(lower) || lower.startsWith(RESERVED_COOKIE_PREFIX)
    : lower.startsWith(RESERVED_COOKIE_PREFIX);
  if (reserved) {
    return {
      ok: false,
      reason: `cookie names starting with ${RESERVED_COOKIE_PREFIX} are reserved`,
    };
  }
  return { ok: true, pattern };
}

function validateScript(pattern: string): PatternResult {
  const rest = pattern.startsWith('https://') ? pattern.slice('https://'.length) : pattern;
  const slash = rest.indexOf('/');
  const authority = slash === -1 ? rest : rest.slice(0, slash);
  const path = slash === -1 ? '' : rest.slice(slash);
  const [host = '', port, ...extra] = authority.toLowerCase().split(':');
  const portOk = port === undefined || (/^\d{1,5}$/.test(port) && Number(port) <= 65535);
  if (extra.length > 0 || !HOST.test(host) || !portOk || !PATH.test(path)) {
    return {
      ok: false,
      reason:
        'a script pattern is https://host[/path] or host[/path] (no query, wildcard, regex or spaces)',
    };
  }
  return { ok: true, pattern };
}
