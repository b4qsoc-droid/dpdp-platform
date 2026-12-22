/** Fetch with retry: network errors and 5xx are retried up to 3 times with exponential backoff. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`dpdp: request failed (${status} ${code})`);
  }
}

export interface RequestInit2 {
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: unknown;
}

export const MAX_RETRIES = 3;
export const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Sends the request. Retries re-send the very same headers and body, so the same Idempotency-Key
 * and nonce reach the server each time. Resolves with the parsed JSON body and status.
 */
export async function request(
  fetchFn: typeof fetch,
  sleep: (ms: number) => Promise<void>,
  url: string,
  init: RequestInit2,
): Promise<{ status: number; body: unknown }> {
  const payload = init.body === undefined ? undefined : JSON.stringify(init.body);
  const headers: Record<string, string> = { accept: 'application/json', ...init.headers };
  if (payload !== undefined) headers['content-type'] = 'application/json';
  for (let attempt = 0; ; attempt++) {
    let res: Response | null;
    try {
      res = await fetchFn(url, {
        method: init.method,
        headers,
        body: payload,
        credentials: 'omit',
        mode: 'cors',
      });
    } catch {
      res = null;
    }
    if (res && res.status < 500) {
      const body: unknown = await res.json().catch(() => null);
      if (res.status >= 400) {
        const code = (body as { error?: { code?: string } } | null)?.error?.code;
        throw new ApiError(res.status, code || 'error');
      }
      return { status: res.status, body };
    }
    if (attempt >= MAX_RETRIES) {
      throw new ApiError(res ? res.status : 0, res ? 'server_error' : 'network');
    }
    await sleep(400 * 2 ** attempt + Math.floor(Math.random() * 100));
  }
}
