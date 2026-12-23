/**
 * LOCAL DEVELOPMENT ONLY. Serves the synthetic test site and the API it calls, so the SDK can be
 * exercised end to end before apps/web exists:
 *
 *   http://localhost:4010   examples/test-site/*   (loads the SDK from the app: http://localhost:4012/sdk/v1/sdk.js)
 *   http://localhost:4011   the real /api/v1 router (Better Auth, consent routes, RLS database)
 *
 * The SDK comes from the web app (`pnpm --filter @dpdp/web start --port 4012`), the way a customer's page loads it from
 * another origin, with its integrity hash. The page's CSP allows exactly that one script origin.
 * The test site is served with a STRICT CSP (no inline script or style, connect only to :4011), so
 * the SDK is proven to work without 'unsafe-inline'. Pass ?csp=off to compare.
 *
 * The API is the same composition apps/web serves (createAuthServer plus createConsentRoutes; the
 * privacy routes are not needed by the SDK), so the SDK's cross-origin calls are answered by D1's real CORS handling: only an Origin
 * that is a VERIFIED domain of the site key's application gets Access-Control-* headers. There is no
 * CORS code in this file. Nothing here is a production server.
 */
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAuthServer, loadAuthEnv } from '@dpdp/auth';
import { config as loadEnv } from 'dotenv';
import { createConsentRoutes } from '../src/index.js';
import { signSubjectToken } from '../test/support/subject-token.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const SITE_DIR = path.join(repoRoot, 'examples/test-site');
const SDK_BASE = process.env.SDK_BASE_URL ?? 'http://localhost:4012';
const SDK_URL = `${SDK_BASE}/sdk/v1/sdk.js`;
// TEST_SITE_PORT (default 4010) moves the site; the API is always the next port (4011).
const SITE_PORT = Number(process.env.TEST_SITE_PORT ?? 4010);
const API_PORT = SITE_PORT + 1;

loadEnv({ path: path.join(repoRoot, '.env'), quiet: true });
const env = loadAuthEnv({ ...process.env, NODE_ENV: 'development' });
if (!['localhost', '127.0.0.1'].includes(new URL(env.REDIS_URL).hostname)) {
  throw new Error('This development server only runs against local Redis');
}
const server = createAuthServer({
  env,
  extraRoutes: ({ hasher, redis }) => createConsentRoutes({ hasher, redis }),
});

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
  const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await readBody(req);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
  }
  const response = await server.handle(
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

/**
 * The test site's tiny BACKEND (B5): signs a subject token with the synthetic per-application secret from
 * the seed file. A real site signs for the logged-in user only; this one has no users, so it signs for
 * the subject named in the query. That is acceptable ONLY because everything here is synthetic.
 */
function handleSubjectToken(url: URL, res: ServerResponse) {
  const subject = url.searchParams.get('subject');
  if (!subject) {
    res.writeHead(400).end('subject required');
    return;
  }
  const seed = JSON.parse(readFileSync(path.join(SITE_DIR, '.seed.json'), 'utf8')) as {
    tenant_id: string;
    application_id: string;
    signing_secret: { kid: string; secret: string };
  };
  const token = signSubjectToken({
    secret: seed.signing_secret.secret,
    kid: seed.signing_secret.kid,
    tenantId: seed.tenant_id,
    applicationId: seed.application_id,
    subject,
  });
  res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }).end(token);
}

/**
 * Fills in the SDK address and its integrity hash, read from the app that serves it. `?bad_sri=1` sends a
 * wrong hash, to show the browser refusing the script.
 */
async function withSdk(html: string, url: URL): Promise<string> {
  const bytes = Buffer.from(await (await fetch(SDK_URL)).arrayBuffer());
  const good = `sha384-${createHash('sha384').update(bytes).digest('base64')}`;
  const integrity = url.searchParams.has('bad_sri') ? `sha384-${'A'.repeat(64)}` : good;
  return html.replaceAll('__SDK_URL__', SDK_URL).replaceAll('__SDK_INTEGRITY__', integrity);
}

async function handleSite(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', `http://localhost:${SITE_PORT}`);
  if (url.pathname === '/subject-token') return handleSubjectToken(url, res);
  const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
  const file = path.resolve(SITE_DIR, rel);
  // Stay inside the site folder, and never serve the seed file (it holds a local server key).
  if (!file.startsWith(SITE_DIR + path.sep) || path.basename(file).startsWith('.')) {
    res.writeHead(404).end('not found');
    return;
  }
  try {
    let data = await readFile(file);
    if (path.extname(file) === '.html') data = Buffer.from(await withSdk(data.toString(), url));
    const headers: Record<string, string> = {
      'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    };
    if (url.searchParams.get('csp') !== 'off' && path.extname(file) === '.html') {
      headers['content-security-policy'] = [
        "default-src 'none'",
        `script-src 'self' ${SDK_BASE}`,
        "style-src 'self'",
        "img-src 'self'",
        `connect-src 'self' http://localhost:${API_PORT}`,
        "base-uri 'none'",
        "form-action 'none'",
      ].join('; ');
    }
    // index.html names the default API port; point it at the configured one.
    const body =
      path.extname(file) === '.html'
        ? data.toString('utf8').replaceAll('http://localhost:4011', `http://localhost:${API_PORT}`)
        : data;
    res.writeHead(200, headers).end(body);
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
