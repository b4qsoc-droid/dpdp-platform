import { NextResponse, type NextRequest } from 'next/server';

/**
 * Security headers on every response, and a per-request CSP nonce.
 *
 * - script-src: our own scripts plus the ones Next injects, each carrying this request's nonce
 *   ('strict-dynamic' lets those load their chunks). No 'unsafe-inline'; 'unsafe-eval' only in dev.
 * - Nothing may be framed, nothing may load plugins, forms post only to us, the page may talk only to
 *   its own origin and the object store that receives signed uploads (the app has no third-party
 *   script, style, font, image or analytics).
 * - Referrer-Policy: no-referrer, so the invitation token in a URL never leaks to another site.
 *
 * CSRF is not handled here: the REST router refuses a cookie-authenticated write whose Origin is not
 * ours (403 invalid_origin) and Better Auth checks the same, on top of SameSite=Lax cookies.
 *
 * A page never takes a form body: see `isScriptlessPagePost`.
 */
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const isDev = process.env.NODE_ENV === 'development';
  const https = new URL(process.env.APP_BASE_URL ?? 'http://localhost').protocol === 'https:';
  const uploads = objectStoreOrigins();
  const csp = [
    `default-src 'self'`,
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ''}`,
    `style-src 'self' ${isDev ? "'unsafe-inline'" : `'nonce-${nonce}'`}`,
    `img-src 'self' data:`,
    `font-src 'self'`,
    // Document uploads (M28) go from the browser straight to a short-lived signed URL in the private
    // quarantine bucket, so the object store's origin is the one other place the page may talk to.
    `connect-src 'self'${uploads ? ` ${uploads}` : ''}`,
    `object-src 'none'`,
    `base-uri 'none'`,
    `form-action 'self'`,
    `frame-ancestors 'none'`,
    ...(https ? ['upgrade-insecure-requests'] : []),
  ].join('; ');

  if (isScriptlessPagePost(request)) {
    // Back to the same page (and query) as a GET; the body is never read, rendered or logged.
    const target = new URL(process.env.APP_BASE_URL ?? request.nextUrl.origin);
    target.pathname = request.nextUrl.pathname;
    target.search = request.nextUrl.search;
    return withSecurityHeaders(NextResponse.redirect(target, 303), csp, https);
  }

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('content-security-policy', csp);

  return withSecurityHeaders(
    NextResponse.next({ request: { headers: requestHeaders } }),
    csp,
    https,
  );
}

/**
 * A POST (or PUT, PATCH, DELETE) to a page rather than to /api: a browser submitting a form by itself
 * because the page's script has not started (slow load, blocked script, wrong origin in dev). The
 * sign-in, sign-up, MFA and privacy-centre forms say method="post", so the password or code is in the
 * body, never in the URL; the pages have no server actions and nothing to do with that body. Next's own
 * server-action requests carry a `next-action` header and are left alone.
 */
function isScriptlessPagePost(request: NextRequest): boolean {
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return false;
  const path = request.nextUrl.pathname;
  if (path === '/api' || path.startsWith('/api/') || path.startsWith('/_next/')) return false;
  return !request.headers.has('next-action');
}

function withSecurityHeaders(response: NextResponse, csp: string, https: boolean): NextResponse {
  response.headers.set('content-security-policy', csp);
  response.headers.set('x-content-type-options', 'nosniff');
  response.headers.set('x-frame-options', 'DENY');
  response.headers.set('referrer-policy', 'no-referrer');
  response.headers.set('cross-origin-opener-policy', 'same-origin');
  response.headers.set('cross-origin-resource-policy', 'same-origin');
  response.headers.set(
    'permissions-policy',
    'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
  );
  if (https)
    response.headers.set('strict-transport-security', 'max-age=31536000; includeSubDomains');
  return response;
}

/** Origin(s) of the object store signed upload URLs point at: S3_ENDPOINT, else regional AWS S3. */
function objectStoreOrigins(): string {
  const endpoint = process.env.S3_ENDPOINT;
  if (endpoint) {
    try {
      return new URL(endpoint).origin;
    } catch {
      return '';
    }
  }
  const region = process.env.S3_REGION;
  return region && /^[a-z0-9-]+$/.test(region) ? `https://*.s3.${region}.amazonaws.com` : '';
}

export const config = {
  matcher: [
    {
      // /sdk/v1/ is a public script other sites load: no CSP nonce, and no same-origin resource policy.
      source: '/((?!_next/static|_next/image|favicon.ico|sdk/v1/).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
