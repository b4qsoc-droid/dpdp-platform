import { NextResponse, type NextRequest } from 'next/server';

/**
 * Security headers on every response, and a per-request CSP nonce.
 *
 * - script-src: our own scripts plus the ones Next injects, each carrying this request's nonce
 *   ('strict-dynamic' lets those load their chunks). No 'unsafe-inline'; 'unsafe-eval' only in dev.
 * - Nothing may be framed, nothing may load plugins, forms post only to us, the page may talk only to
 *   its own origin (the app has no third-party script, style, font, image or analytics). The one
 *   exception: the evidence pages may also upload to the object storage origin (see below).
 * - Referrer-Policy: no-referrer, so the invitation token in a URL never leaks to another site.
 *
 * CSRF is not handled here: the REST router refuses a cookie-authenticated write whose Origin is not
 * ours (403 invalid_origin) and Better Auth checks the same, on top of SameSite=Lax cookies.
 */
/**
 * Evidence files go from the browser straight to object storage with a signed URL (M29), so those
 * pages, and only those, may also connect to the storage origin (S3_ENDPOINT, or the AWS addresses
 * of the quarantine bucket when no endpoint is set). Nothing else is added.
 */
function storageConnectSources(pathname: string): string[] {
  if (!pathname.startsWith('/governance/evidence')) return [];
  const endpoint = process.env.S3_ENDPOINT;
  if (endpoint) return [new URL(endpoint).origin];
  const region = process.env.S3_REGION;
  const bucket = process.env.S3_BUCKET_QUARANTINE;
  if (!region || !bucket) return [];
  return [`https://${bucket}.s3.${region}.amazonaws.com`, `https://s3.${region}.amazonaws.com`];
}

export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const isDev = process.env.NODE_ENV === 'development';
  const https = new URL(process.env.APP_BASE_URL ?? 'http://localhost').protocol === 'https:';
  const csp = [
    `default-src 'self'`,
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ''}`,
    `style-src 'self' ${isDev ? "'unsafe-inline'" : `'nonce-${nonce}'`}`,
    `img-src 'self' data:`,
    `font-src 'self'`,
    `connect-src ${["'self'", ...storageConnectSources(request.nextUrl.pathname)].join(' ')}`,
    `object-src 'none'`,
    `base-uri 'none'`,
    `form-action 'self'`,
    `frame-ancestors 'none'`,
    ...(https ? ['upgrade-insecure-requests'] : []),
  ].join('; ');

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('content-security-policy', csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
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

export const config = {
  matcher: [
    {
      source: '/((?!_next/static|_next/image|favicon.ico).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
