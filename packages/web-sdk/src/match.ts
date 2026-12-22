/**
 * Tracker matching. Same rules as the server's validation (packages/consent/src/tracker-pattern.ts).
 * No regular expressions are built from configuration.
 */

/** COOKIE: exact name, or a prefix with one trailing `*`. */
export function matchCookie(pattern: string, name: string): boolean {
  return pattern.charAt(pattern.length - 1) === '*'
    ? name.indexOf(pattern.slice(0, -1)) === 0
    : name === pattern;
}

/** The SDK's own cookie and anything under its prefix is never deleted. */
export const isReservedCookie = (name: string) => name.toLowerCase().indexOf('dpdp_') === 0;

/**
 * SCRIPT: `https://host[:port][/path]` or `host[:port][/path]`. Matches when the script URL's host
 * equals the pattern host and its path starts with the pattern path. Query and fragment are ignored.
 */
export function matchScript(pattern: string, src: string, base: string): boolean {
  const rest = pattern.indexOf('https://') === 0 ? pattern.slice(8) : pattern;
  const slash = rest.indexOf('/');
  const host = (slash === -1 ? rest : rest.slice(0, slash)).toLowerCase();
  const path = slash === -1 ? '' : rest.slice(slash);
  let url: URL;
  try {
    url = new URL(src, base);
  } catch {
    return false;
  }
  return url.host.toLowerCase() === host && url.pathname.indexOf(path) === 0;
}
