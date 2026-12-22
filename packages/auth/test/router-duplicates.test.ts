import { describe, expect, it } from 'vitest';
import {
  assertNoDuplicateRoutes,
  defineRoute,
  createRouter,
  type RouteDefinition,
} from '../src/http.js';

const handler = async () => ({ body: {} });
const tenant = (method: 'GET' | 'POST', path: string) =>
  defineRoute({
    method,
    path,
    auth: 'tenant',
    permission: { action: 'read', module: 'tenant_admin' },
    handler,
  });
const siteKey = (path: string) =>
  defineRoute({
    method: 'POST',
    path,
    auth: 'site_key',
    permission: { action: 'create', module: 'consent' },
    handler,
  });
const apiKey = (path: string) =>
  defineRoute({
    method: 'POST',
    path,
    auth: 'api_key',
    permission: { action: 'create', module: 'consent' },
    handler,
  });

describe('the router refuses duplicate routes at startup', () => {
  it('allows exactly one site_key and one api_key route on the same method and path', () => {
    const pair = [siteKey('/api/v1/consent/events'), apiKey('/api/v1/consent/events')];
    expect(() => assertNoDuplicateRoutes(pair)).not.toThrow();
    // Same method on different paths, and the same path on different methods, are different routes.
    expect(() =>
      assertNoDuplicateRoutes([
        tenant('GET', '/api/v1/a'),
        tenant('POST', '/api/v1/a'),
        tenant('GET', '/api/v1/b'),
      ]),
    ).not.toThrow();
  });

  it.each([
    ['two tenant routes', [tenant('GET', '/api/v1/a'), tenant('GET', '/api/v1/a')]],
    [
      'the same path with another parameter name',
      [tenant('GET', '/api/v1/a/:id'), tenant('GET', '/api/v1/a/:name')],
    ],
    ['two site_key routes', [siteKey('/api/v1/x'), siteKey('/api/v1/x')]],
    ['two api_key routes', [apiKey('/api/v1/x'), apiKey('/api/v1/x')]],
    [
      'a tenant route next to a site_key route',
      [tenant('POST', '/api/v1/x'), siteKey('/api/v1/x')],
    ],
    [
      'a third route beside the allowed pair',
      [siteKey('/api/v1/x'), apiKey('/api/v1/x'), apiKey('/api/v1/x')],
    ],
  ] as [string, RouteDefinition[]][])('rejects %s', (_name, routes) => {
    expect(() => assertNoDuplicateRoutes(routes)).toThrow(/Duplicate route/);
  });

  it('createRouter throws at startup, before any request', () => {
    const deps = { env: { APP_BASE_URL: 'http://localhost:3000' } } as never;
    const dup = [tenant('GET', '/api/v1/a'), tenant('GET', '/api/v1/a')];
    expect(() => createRouter(deps, dup)).toThrow(/Duplicate route GET \/api\/v1\/a/);
    expect(() => createRouter(deps, [siteKey('/api/v1/e'), apiKey('/api/v1/e')])).not.toThrow();
  });
});
