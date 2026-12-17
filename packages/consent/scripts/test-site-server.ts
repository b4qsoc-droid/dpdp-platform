/**
 * LOCAL DEVELOPMENT ONLY. Serves the synthetic test site and the API it calls, so the SDK can be
 * exercised end to end before apps/web exists:
 *
 *   http://localhost:4010   examples/test-site/*  and  /dpdp/v1/sdk.js  (packages/web-sdk/dist/sdk.js)
 *   http://localhost:4011   the real /api/v1 router (Better Auth, consent routes, RLS database)
 *
 * The test site is served with a STRICT CSP (no inline script or style, connect only to :4011), so
 * the SDK is proven to work without 'unsafe-inline'. Pass ?csp=off to compare.
 *
 * The API needs CORS for the SDK's cross-origin calls. The production router has no CORS handling
 * yet (question for D1); this file adds a dev-only shim for localhost origins on the three
 * site-key routes. Nothing here is a production server.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RedisRateLimiter,
  SmtpMailer,
  createAuth,
  createRouter,
  createRoutes,
  loadAuthEnv,
} from '@dpdp/auth';
import { LookupHasher } from '@dpdp/crypto';
import { config as loadEnv } from 'dotenv';
import { Redis } from 'ioredis';
import { createConsentRoutes } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const SITE_DIR = path.join(repoRoot, 'examples/test-site');
const SDK_FILE = path.join(repoRoot, 'packages/web-sdk/dist/sdk.js');
const SITE_PORT = 4010;
const API_PORT = 4011;
const CORS_PATHS = new Set([
  '/api/v1/sdk/config',
  '/api/v1/consent/events',
  '/api/v1/consent/withdraw',
]);

loadEnv({ path: path.join(repoRoot, '.env'), quiet: true });
const env = loadAuthEnv({ ...process.env, NODE_ENV: 'development' });
if (!['localhost', '127.0.0.1'].includes(new URL(env.REDIS_URL).hostname)) {
  throw new Error('This development server only runs against local Redis');
}
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2 });
const mailer = new SmtpMailer(env);
const hasher = LookupHasher.fromEnv({ LOOKUP_HMAC_KEY: env.LOOKUP_HMAC_KEY });
const auth = createAuth({ env, mailer, limiter: new RedisRateLimiter(redis), hasher });
const router = createRouter({ auth, env, hasher }, [
  ...createRoutes(auth),
  ...createConsentRoutes({ hasher, redis }),
]);

const isLocalOrigin = (origin: string | undefined) => {
  if (!origin || !URL.canParse(origin)) return false;
  const u = new URL(origin);
  return u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1');
};

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 1_000_000) throw new Error('body too large');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function handleApi(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', `http://localhost:${API_PORT}`);
  const origin = req.headers.origin;
  const cors = CORS_PATHS.has(url.pathname) && isLocalOrigin(origin);
  const corsHeaders: Record<string, string> = cors
    ? {
        'access-control-allow-origin': origin!,
        vary: 'Origin',
        'access-control-expose-headers': 'x-request-id',
      }
    : {};
  if (req.method === 'OPTIONS') {
    res.writeHead(cors ? 204 : 404, {
      ...corsHeaders,
      'access-control-allow-methods': 'GET, POST',
      'access-control-allow-headers':
        'content-type, x-site-key, x-subject-ref, idempotency-key, accept',
      'access-control-max-age': '600',
    });
    return res.end();
  }
  const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await readBody(req);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
  }
  const response = await router.handle(
    new Request(url, {
      method: req.method,
      headers,
      ...(body ? { body: new Uint8Array(body) } : {}),
    }),
  );
  const out: Record<string, string | string[]> = {};
  response.headers.forEach((v, k) => {
    if (k !== 'set-cookie') out[k] = v;
  });
  Object.assign(out, corsHeaders);
  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) out['set-cookie'] = cookies;
  res.writeHead(response.status, out);
  res.end(Buffer.from(await response.arrayBuffer()));
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
};

async function handleSite(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', `http://localhost:${SITE_PORT}`);
  let file: string;
  if (url.pathname === '/dpdp/v1/sdk.js') file = SDK_FILE;
  else {
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    file = path.resolve(SITE_DIR, rel);
    // Stay inside the site folder, and never serve the seed file (it holds a local server key).
    if (!file.startsWith(SITE_DIR + path.sep) || path.basename(file).startsWith('.')) {
      res.writeHead(404).end('not found');
      return;
    }
  }
  try {
    const data = await readFile(file);
    const headers: Record<string, string> = {
      'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    };
    if (url.searchParams.get('csp') !== 'off' && path.extname(file) === '.html') {
      headers['content-security-policy'] = [
        "default-src 'none'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self'",
        `connect-src http://localhost:${API_PORT}`,
        "base-uri 'none'",
        "form-action 'none'",
      ].join('; ');
    }
    res.writeHead(200, headers).end(data);
  } catch {
    res.writeHead(404).end('not found');
  }
}

const guard =
  (fn: (req: IncomingMessage, res: ServerResponse) => Promise<unknown>) =>
  (req: IncomingMessage, res: ServerResponse) => {
    fn(req, res).catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  };

createServer(guard(handleApi)).listen(API_PORT, '127.0.0.1', () => {
  console.log(`API        http://localhost:${API_PORT}/api/v1  (development only)`);
});
createServer(guard(handleSite)).listen(SITE_PORT, '127.0.0.1', () => {
  console.log(`Test site  http://localhost:${SITE_PORT}/  (strict CSP; add ?csp=off to disable)`);
});
