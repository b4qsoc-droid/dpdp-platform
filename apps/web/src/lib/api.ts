import 'server-only';
import { headers } from 'next/headers';
import { getServer } from './server';

export interface ApiResult<T> {
  status: number;
  ok: boolean;
  data: T | null;
  error: { code: string; message: string } | null;
}

/**
 * Calls the REST router in-process (no network hop) with the visitor's cookies, exactly as the
 * browser would. Every authorisation decision is the router's: a page never decides access, it only
 * reacts to the answer (401, 403, 404...). Writes carry our own Origin, as a browser's would.
 */
export async function api<T>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<ApiResult<T>> {
  const server = getServer();
  const incoming = await headers();
  const origin = new URL(server.env.APP_BASE_URL).origin;
  const requestHeaders = new Headers();
  const cookie = incoming.get('cookie');
  if (cookie) requestHeaders.set('cookie', cookie);
  const language = incoming.get('accept-language'); // notices follow the visitor's language (M35)
  if (language) requestHeaders.set('accept-language', language);
  requestHeaders.set('user-agent', incoming.get('user-agent') ?? 'dpdp-web');
  // Production sits behind a proxy that sets this header (see SECURITY.md); locally it is absent.
  requestHeaders.set('x-forwarded-for', incoming.get('x-forwarded-for') ?? '127.0.0.1');
  if (method !== 'GET') requestHeaders.set('origin', origin);
  if (body !== undefined) requestHeaders.set('content-type', 'application/json');
  const response = await server.handle(
    new Request(new URL(path, origin), {
      method,
      headers: requestHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  const text = await response.text();
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  const envelope = (parsed as { error?: { code?: string; message?: string } } | null)?.error;
  return {
    status: response.status,
    ok: response.ok,
    data: response.ok ? (parsed as T) : null,
    error: response.ok
      ? null
      : { code: envelope?.code ?? 'error', message: envelope?.message ?? 'Request failed' },
  };
}
