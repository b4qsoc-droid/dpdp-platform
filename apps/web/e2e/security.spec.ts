/**
 * Browser-facing security properties of the production build: CSP with a nonce, response headers,
 * cookie attributes, CSRF refusal for cookie-authenticated writes, no CORS on session routes, and no
 * secret in anything the browser can download. Secret values are never printed: a failure names the
 * variable, not the value.
 */
import { BASE_URL } from './env';
import { expect, test } from '@playwright/test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVerifiedUser, newContext, signInViaApi, uniqueEmail } from './helpers';

const staticDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.next/static');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    return statSync(file).isDirectory() ? walk(file) : [file];
  });
}

/** Env values that must never reach a browser. Only names are ever reported. */
function secretValues(): Array<[string, string]> {
  const names = [
    'BETTER_AUTH_SECRET',
    'LOOKUP_HMAC_KEY',
    'ENCRYPTION_MASTER_KEY_V1',
    'REDIS_PASSWORD',
    'POSTGRES_OWNER_PASSWORD',
    'DPDP_APP_DB_PASSWORD',
    'DPDP_AUTH_DB_PASSWORD',
    'DPDP_PLATFORM_DB_PASSWORD',
    'S3_SECRET_ACCESS_KEY',
    'SMTP_PASSWORD',
  ];
  const found: Array<[string, string]> = names.flatMap((name): Array<[string, string]> => {
    const value = process.env[name];
    return value && value.length >= 8 ? [[name, value]] : [];
  });
  for (const name of [
    'DATABASE_URL',
    'DATABASE_AUTH_URL',
    'DATABASE_PLATFORM_URL',
    'DATABASE_MIGRATION_URL',
    'REDIS_URL',
  ]) {
    try {
      const password = decodeURIComponent(new URL(process.env[name] ?? '').password);
      if (password.length >= 8) found.push([`${name} password`, password]);
    } catch {
      // not set or not a URL
    }
  }
  return found;
}

test.describe('headers and CSP', () => {
  test('every page carries a nonce-based CSP and the hardening headers', async ({ request }) => {
    const first = await request.get('/sign-in');
    const second = await request.get('/sign-in');
    expect(first.status()).toBe(200);
    const csp = first.headers()['content-security-policy'] ?? '';
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
    expect(nonce).toBeTruthy();
    const scriptSrc = csp.split(';').find((d) => d.trim().startsWith('script-src')) ?? '';
    expect(scriptSrc).not.toContain('unsafe-inline');
    expect(scriptSrc).not.toContain('unsafe-eval');
    for (const directive of [
      `default-src 'self'`,
      `object-src 'none'`,
      `base-uri 'none'`,
      `form-action 'self'`,
      `frame-ancestors 'none'`,
      `connect-src 'self'`,
    ]) {
      expect(csp).toContain(directive);
    }
    // connect-src: our origin plus, at most, the object store that receives signed document uploads.
    const connectSrc = (csp.split(';').find((d) => d.trim().startsWith('connect-src')) ?? '')
      .trim()
      .split(/\s+/)
      .slice(1);
    expect(connectSrc[0]).toBe(`'self'`);
    expect(connectSrc.length).toBeLessThanOrEqual(2);
    for (const source of connectSrc.slice(1)) {
      expect(source).toMatch(
        /^(https?:\/\/[^\s*/]+|https:\/\/\*\.s3\.[a-z0-9-]+\.amazonaws\.com)$/,
      );
    }
    // A fresh nonce per request, and every inline script in the HTML carries this request's nonce.
    const secondNonce = /'nonce-([^']+)'/.exec(
      second.headers()['content-security-policy'] ?? '',
    )?.[1];
    expect(secondNonce).toBeTruthy();
    expect(secondNonce).not.toBe(nonce);
    const html = await first.text();
    const scriptTags = html.match(/<script\b[^>]*>/g) ?? [];
    expect(scriptTags.length).toBeGreaterThan(0);
    for (const tag of scriptTags) expect(tag).toContain(`nonce="${nonce}"`);

    const headers = first.headers();
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['referrer-policy']).toBe('no-referrer');
    expect(headers['cross-origin-opener-policy']).toBe('same-origin');
    expect(headers['cross-origin-resource-policy']).toBe('same-origin');
    expect(headers['permissions-policy']).toContain('camera=()');
    expect(headers['x-powered-by']).toBeUndefined();
  });

  test('the browser really enforces it: injected markup cannot run script', async ({ page }) => {
    const violations: string[] = [];
    page.on('console', (message) => {
      if (message.text().includes('Content Security Policy')) violations.push(message.text());
    });
    await page.goto('/sign-in');
    // What an XSS bug would give an attacker: markup with an inline handler, or a parser-inserted
    // inline script. 'strict-dynamic' trusts scripts created by our own scripts, never markup.
    const ran = await page.evaluate(() => {
      const host = document.createElement('div');
      host.innerHTML = '<button id="x" onclick="window.__injected = 1">x</button>';
      document.body.appendChild(host);
      (host.firstElementChild as HTMLButtonElement).click();
      document.write('<script>window.__injected = 2</script>');
      return (window as unknown as { __injected?: number }).__injected ?? 0;
    });
    expect(ran).toBe(0);
    expect(violations.length).toBeGreaterThanOrEqual(1);
  });
});

test.describe('cookies, CSRF and CORS', () => {
  test('session cookies are HttpOnly, Secure and SameSite=Lax', async ({ browser }) => {
    const context = await newContext(browser);
    const email = uniqueEmail('cookies');
    await createVerifiedUser(context, email);
    await signInViaApi(context, email);
    const cookies = (await context.cookies()).filter(
      (c) => c.name.startsWith('dpdp') || c.name.includes('session'),
    );
    expect(cookies.length).toBeGreaterThan(0);
    for (const cookie of cookies) {
      expect(cookie.httpOnly, `${cookie.name} httpOnly`).toBe(true);
      expect(cookie.secure, `${cookie.name} secure`).toBe(true);
      expect(cookie.sameSite, `${cookie.name} sameSite`).toBe('Lax');
    }
    await context.close();
  });

  test('a cookie-authenticated write from another origin, or with none, is refused', async ({
    browser,
  }) => {
    const context = await newContext(browser);
    const email = uniqueEmail('csrf');
    await createVerifiedUser(context, email);
    await signInViaApi(context, email);
    const me = await context.request.get('/api/v1/me');
    expect(me.status()).toBe(200);

    const target = '/api/v1/session/tenant';
    const body = { tenant_id: '0198a1c2-0000-7000-8000-000000000001' };
    const foreign = await context.request.put(target, {
      headers: { origin: 'https://evil.example.test' },
      data: body,
    });
    expect(foreign.status()).toBe(403);
    expect(((await foreign.json()) as { error: { code: string } }).error.code).toBe(
      'invalid_origin',
    );
    const none = await context.request.put(target, { data: body });
    expect(none.status()).toBe(403);
    expect(((await none.json()) as { error: { code: string } }).error.code).toBe('invalid_origin');
    // Our own origin gets past the CSRF check (and is then refused for another reason: not a member).
    const own = await context.request.put(target, { headers: { origin: BASE_URL }, data: body });
    expect(((await own.json()) as { error: { code: string } }).error.code).not.toBe(
      'invalid_origin',
    );

    // Better Auth's own endpoints check the origin as well.
    const signOut = await context.request.post('/api/auth/sign-out', {
      headers: { origin: 'https://evil.example.test' },
      data: {},
    });
    expect(signOut.status()).toBe(403);
    expect((await context.request.get('/api/v1/me')).status()).toBe(200);
    await context.close();
  });

  test('session routes send no CORS headers, not even for a preflight', async ({ request }) => {
    const origin = 'https://evil.example.test';
    const get = await request.get('/api/v1/me', { headers: { origin } });
    expect(get.status()).toBe(401);
    for (const name of Object.keys(get.headers())) expect(name).not.toMatch(/^access-control-/);
    const preflight = await request.fetch('/api/v1/me', {
      method: 'OPTIONS',
      headers: {
        origin,
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'content-type',
      },
    });
    for (const name of Object.keys(preflight.headers()))
      expect(name).not.toMatch(/^access-control-/);
    expect(preflight.headers()['access-control-allow-credentials']).toBeUndefined();
  });
});

test.describe('secrets', () => {
  test('no secret is in the client bundles or in a page the server renders', async ({
    request,
  }) => {
    const secrets = secretValues();
    expect(secrets.length).toBeGreaterThan(3);
    const files = walk(staticDir).filter((f) => /\.(js|css|map|json|html|txt)$/.test(f));
    expect(files.length).toBeGreaterThan(5);
    const leaks: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      for (const [name, value] of secrets) {
        if (text.includes(value)) leaks.push(`${name} in ${path.relative(staticDir, file)}`);
      }
    }
    for (const route of ['/sign-in', '/sign-up', '/verify-email', '/accept-invitation']) {
      const text = await (await request.get(route)).text();
      for (const [name, value] of secrets) {
        if (text.includes(value)) leaks.push(`${name} in ${route}`);
      }
    }
    expect(leaks).toEqual([]);
  });
});
