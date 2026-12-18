/** Browser-side calls to our own API (same origin: the session cookie and Origin header go along). */
export interface ClientResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
  /** Better Auth sends `{ code, message }`, our REST API `{ error: { code, message } }`. */
  code: string | null;
  message: string | null;
  /** `error.details` of our REST API (field or row codes, never submitted values), when present. */
  details: unknown;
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
      message: 'Could not reach the server.',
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
  };
}

/** A short, safe sentence for the visitor. Falls back to the API's own message. */
export function describeError(result: ClientResult<unknown>, fallback: string): string {
  switch (result.code) {
    case 'network':
      return 'Could not reach the server. Check your connection and try again.';
    case 'RATE_LIMITED':
    case 'rate_limited':
      return 'Too many attempts. Wait a moment and try again.';
    case 'invalid_origin':
      return 'This request was refused because it did not come from this site. Reload the page.';
    case 'tenant_suspended':
      return 'This workspace is suspended: changes are paused until it is reactivated.';
    case 'subscription_expired':
      return 'The subscription has expired: existing data stays readable, but changes are paused.';
    case 'mfa_required':
      return 'Complete the second-factor check first.';
    case 'role_not_permitted':
    case 'forbidden':
      return 'Your role is not allowed to do this.';
    default:
      return result.status === 429
        ? 'Too many attempts. Wait a moment and try again.'
        : (result.message ?? fallback);
  }
}
