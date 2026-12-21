import { SOURCE_LOCALE } from '@/i18n/config';

/** Browser-side calls to our own API (same origin: the session cookie and Origin header go along). */
export interface ClientResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
  /** Better Auth sends `{ code, message }`, our REST API `{ error: { code, message } }`. */
  code: string | null;
  message: string | null;
  /** `error.details` of our REST API (field or row codes, never submitted values), when present. */
  details?: unknown;
  /** The parsed response body as sent (an error body may carry extra top-level fields). */
  raw?: unknown;
}

export async function send<T = unknown>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
  /** Extra request headers, e.g. `Idempotency-Key`. */
  extraHeaders?: Record<string, string>,
): Promise<ClientResult<T>> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...extraHeaders,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    return {
      ok: false,
      status: 0,
      data: null,
      code: 'network',
      message: null,
      details: null,
    };
  }
  const text = await response.text();
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  const record = (parsed ?? {}) as {
    code?: string;
    message?: string;
    error?: { code?: string; message?: string; details?: unknown };
  };
  const code = record.error?.code ?? record.code ?? null;
  const message = record.error?.message ?? record.message ?? null;
  return {
    ok: response.ok,
    status: response.status,
    data: response.ok ? (parsed as T) : null,
    code,
    message,
    details: record.error?.details ?? null,
    raw: parsed,
  };
}

/**
 * A short, safe sentence for the visitor in the UI language. Known codes have their own message.
 * Otherwise the API's own message, which is written in English, is shown only while the UI is in
 * English; in any other language the caller's (already translated) fallback is.
 */
export function describeError(
  t: ((key: string) => string) & { readonly locale: string },
  result: ClientResult<unknown>,
  fallback: string,
): string {
  switch (result.code) {
    case 'network':
      return t('errors.network');
    case 'RATE_LIMITED':
    case 'rate_limited':
      return t('errors.rateLimited');
    case 'invalid_origin':
      return t('errors.invalidOrigin');
    case 'tenant_suspended':
      return t('errors.tenantSuspended');
    case 'subscription_expired':
      return t('errors.subscriptionExpired');
    case 'mfa_required':
      return t('errors.mfaRequired');
    case 'role_not_permitted':
    case 'forbidden':
      return t('errors.forbidden');
    default:
      if (result.status === 429) return t('errors.rateLimited');
      return t.locale === SOURCE_LOCALE ? (result.message ?? fallback) : fallback;
  }
}
