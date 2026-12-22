/**
 * CORS for the public SDK routes (auth: 'site_key') and for nothing else.
 *
 * - Session, tenant, platform, API-key and public routes get no CORS headers at all: they are only
 *   meant to be called from our own origin, and their CSRF check refuses any other Origin.
 * - A preflight carries no site key, so it is answered when the Origin's hostname is a VERIFIED
 *   domain of some active application (a boolean question, see app_hostname_is_verified).
 * - The real request is allowed only if its Origin is a VERIFIED domain of the application its
 *   `X-Site-Key` names (resolveSiteKeyContext). Only then is the Origin echoed back. A domain that
 *   belongs to another tenant, a PENDING domain and a request without Origin never get it.
 * - The answer is always one specific origin, never `*`, and never with credentials: the SDK sends no
 *   cookies, so `Access-Control-Allow-Credentials` is not set.
 * - `Vary: Origin` is on every answer from a route of this kind, so a cache cannot hand one origin's
 *   headers to another.
 */
import { isVerifiedSdkHostname } from '@dpdp/database/internal';

/** Request headers the SDK may send. Anything else in a preflight is refused. */
export const SDK_ALLOWED_HEADERS = [
  'content-type',
  'x-site-key',
  'idempotency-key',
  'x-subject-ref',
  'x-subject-token',
] as const;
/** Response headers the SDK may read (the request id helps support; retry-after drives backoff). */
export const SDK_EXPOSED_HEADERS = ['x-request-id', 'retry-after'] as const;
const PREFLIGHT_MAX_AGE_SECONDS = 600;

/** Mutable per-request CORS state: filled in by the router while it handles the request. */
export interface CorsState {
  /** The matched route is a public SDK route: add `Vary: Origin`. */
  vary: boolean;
  /** Set only after the site key and the Origin were verified together. */
  allowOrigin: string | null;
}

/** `scheme://host[:port]` with an http(s) scheme and nothing else (no path, userinfo or `null`). */
export function parseOrigin(value: string | null): { origin: string; hostname: string } | null {
  if (!value || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.origin !== value) return null; // rejects "null", paths, trailing slash, userinfo
  return { origin: url.origin, hostname: url.hostname };
}

function withVary(headers: Headers): Headers {
  headers.set('vary', 'Origin');
  return headers;
}

/** Adds the response headers for a verified origin. Called for success and error answers alike. */
export function applyCors(response: Response, state: CorsState): Response {
  if (!state.vary && !state.allowOrigin) return response;
  const headers = new Headers(response.headers);
  withVary(headers);
  if (state.allowOrigin) {
    headers.set('access-control-allow-origin', state.allowOrigin);
    headers.set('access-control-expose-headers', SDK_EXPOSED_HEADERS.join(', '));
  }
  return new Response(response.body, { status: response.status, headers });
}

/**
 * Answers a preflight for an SDK route. `methods` are the methods the route table defines for the
 * path. A refused preflight is still a 204 without any `Access-Control-*` header, which makes the
 * browser block the real request.
 */
export async function answerPreflight(
  request: Request,
  methods: readonly string[],
  requestId: string,
): Promise<Response> {
  const headers = withVary(new Headers({ 'x-request-id': requestId, 'cache-control': 'no-store' }));
  const origin = parseOrigin(request.headers.get('origin'));
  const method = request.headers.get('access-control-request-method');
  const requested = (request.headers.get('access-control-request-headers') ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  const allowed =
    origin !== null &&
    method !== null &&
    methods.includes(method) &&
    requested.every((h) => (SDK_ALLOWED_HEADERS as readonly string[]).includes(h)) &&
    (await isVerifiedSdkHostname(origin.hostname));
  if (allowed) {
    headers.set('access-control-allow-origin', origin.origin);
    headers.set('access-control-allow-methods', method);
    if (requested.length) headers.set('access-control-allow-headers', requested.join(', '));
    headers.set('access-control-max-age', String(PREFLIGHT_MAX_AGE_SECONDS));
  }
  return new Response(null, { status: 204, headers });
}
