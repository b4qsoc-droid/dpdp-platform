/**
 * Links in notifications and email point only at our own application. A template names a PATH;
 * the origin always comes from APP_BASE_URL.
 */
const PATH = /^\/[A-Za-z0-9/_-]*$/;

export function isSafePath(path: string): boolean {
  return PATH.test(path) && !path.includes('//');
}

export function absoluteLink(appBaseUrl: string, path: string): string {
  if (!isSafePath(path)) throw new Error('unsafe link path');
  const base = new URL(appBaseUrl);
  const url = new URL(path, base.origin);
  if (url.origin !== base.origin) throw new Error('link left the application origin');
  return url.toString();
}
