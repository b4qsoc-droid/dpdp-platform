/**
 * proxy.ts: a page never accepts a form body. A browser whose script did not start submits the sign-in,
 * sign-up, MFA or privacy-centre form itself (POST, because the forms say so); the proxy sends it back
 * to the same page with 303 and drops the body, so nothing is processed, logged or rendered from it.
 * The REST and auth routes, and a Next server action, are not affected; every answer keeps the
 * security headers.
 */
import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { proxy } from '../src/proxy';

const BASE = 'http://localhost:13100';
const form = (path: string, init: { method?: string; headers?: Record<string, string> } = {}) =>
  new NextRequest(`${BASE}${path}`, {
    method: init.method ?? 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...init.headers },
    body: 'email=someone%40example.test&password=synthetic-typed-value-1',
  });

const passesThrough = (response: Response) =>
  response.status === 200 && response.headers.get('x-middleware-next') === '1';

describe('proxy: a script-less form POST to a page', () => {
  it.each([
    '/sign-in',
    '/sign-in?next=%2Fworkspace',
    '/sign-up',
    '/mfa/setup',
    '/mfa/verify',
    '/p/synthetic-centre/verify',
  ])('POST %s is a 303 back to the same page, with the security headers', (path) => {
    const response = proxy(form(path));
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get('location')!);
    expect(`${location.pathname}${location.search}`).toBe(path);
    expect(response.headers.get('location')).not.toMatch(/password|email=/);
    expect(response.headers.get('content-security-policy')).toContain("form-action 'self'");
    expect(response.headers.get('x-frame-options')).toBe('DENY');
  });

  it('treats PUT, PATCH and DELETE to a page the same way', () => {
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      expect(proxy(form('/sign-in', { method })).status, method).toBe(303);
    }
  });

  it('leaves the REST and auth routes, Next server actions and ordinary page loads alone', () => {
    expect(passesThrough(proxy(form('/api/auth/sign-in/email')))).toBe(true);
    expect(passesThrough(proxy(form('/api/v1/tenant/members')))).toBe(true);
    expect(passesThrough(proxy(form('/sign-in', { headers: { 'next-action': 'abc123' } })))).toBe(
      true,
    );
    expect(passesThrough(proxy(new NextRequest(`${BASE}/sign-in`)))).toBe(true);
    expect(passesThrough(proxy(new NextRequest(`${BASE}/sign-in`, { method: 'HEAD' })))).toBe(true);
  });
});
