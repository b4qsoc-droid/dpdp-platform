import { vi } from 'vitest';
import { createSdk, type Sdk } from '../src/sdk.js';
import type { SdkConfig, SdkOptions } from '../src/types.js';

export const API = 'https://api.example.test';
export const ID = {
  analytics: '0190d1c0-0000-7000-8000-0000000000a1',
  marketing: '0190d1c0-0000-7000-8000-0000000000a2',
  terms: '0190d1c0-0000-7000-8000-0000000000a3',
};

export function makeConfig(over: Partial<SdkConfig> = {}): SdkConfig {
  return {
    application_id: '0190d1c0-0000-7000-8000-000000000001',
    notice_version_id: '0190d1c0-0000-7000-8000-0000000000b1',
    title: 'Our privacy notice',
    locale: 'en-IN',
    sdk_token: 'token-1',
    sdk_token_expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    notice_url: null,
    purposes: [
      {
        purpose_id: ID.terms,
        purpose_key: 'terms',
        purpose_version_id: 'pv-terms',
        title: 'Service terms',
        description: 'Needed to run your account.',
        required: true,
      },
      {
        purpose_id: ID.analytics,
        purpose_key: 'analytics_use',
        purpose_version_id: 'pv-analytics',
        title: 'Statistics',
        description: 'Counts visits.',
        required: false,
      },
      {
        purpose_id: ID.marketing,
        purpose_key: 'marketing_use',
        purpose_version_id: 'pv-marketing',
        title: 'Marketing',
        required: false,
      },
    ],
    cookie_categories: [
      {
        key: 'strictly_necessary',
        name: 'Strictly necessary',
        description: 'Site works.',
        essential: true,
        purpose_id: null,
        trackers: [{ type: 'COOKIE', pattern: 'session_id' }],
      },
      {
        key: 'analytics',
        name: 'Analytics',
        description: 'Statistics cookies.',
        essential: false,
        purpose_id: ID.analytics,
        trackers: [
          { type: 'COOKIE', pattern: '_test_analytics*' },
          { type: 'COOKIE', pattern: 's*' },
          { type: 'SCRIPT', pattern: 'cdn.example.test/analytics/' },
        ],
      },
      {
        key: 'marketing',
        name: 'Marketing',
        description: 'Ad pixel.',
        essential: false,
        purpose_id: ID.marketing,
        trackers: [
          { type: 'COOKIE', pattern: '_test_marketing' },
          { type: 'SCRIPT', pattern: 'https://pixel.example.test' },
        ],
      },
    ],
    ...over,
  };
}

export interface Call {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
}

/** In-memory stand-in for the API. `script` decides each response for a path, in order. */
export function fakeApi(config: () => SdkConfig = () => makeConfig()) {
  const calls: Call[] = [];
  const overrides = new Map<string, (Response | Error | (() => Response | Error))[]>();
  const receipt = (
    body: { decisions?: { purpose_version_id: string; decision: string }[]; purpose_id?: string },
    config: SdkConfig,
  ) => {
    const byVersion = new Map(config.purposes.map((p) => [p.purpose_version_id, p]));
    const decisions = body.decisions
      ? body.decisions.map((d) => ({
          purpose_key: byVersion.get(d.purpose_version_id)!.purpose_key,
          purpose_version: 1,
          decision: d.decision,
        }))
      : [
          {
            purpose_key: config.purposes.find((p) => p.purpose_id === body.purpose_id)!.purpose_key,
            purpose_version: 1,
            decision: 'WITHDRAWN',
          },
        ];
    return {
      receipt_id: '0190d1c0-0000-7000-8000-0000000000c1',
      subject_id: '0190d1c0-0000-7000-8000-0000000000d1',
      notice_version_id: config.notice_version_id,
      recorded_at: new Date().toISOString(),
      decisions,
    };
  };
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = url.pathname.replace('/api/v1', '');
    const headers = Object.fromEntries(
      Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [
        k.toLowerCase(),
        v,
      ]),
    );
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    calls.push({ method: init?.method ?? 'GET', path: path + url.search, headers, body });
    const queue = overrides.get(`${init?.method ?? 'GET'} ${path}`);
    const next = queue?.shift();
    if (next) {
      const r = typeof next === 'function' ? next() : next;
      if (r instanceof Error) throw r;
      return r;
    }
    const cfg = config();
    if (path === '/sdk/config') return json(200, cfg);
    if (path === '/consent/events' || path === '/consent/withdraw')
      return json(201, receipt(body as never, cfg));
    return json(404, { error: { code: 'not_found', message: 'x', request_id: 'r' } });
  });
  return {
    fetch: fetchFn as unknown as typeof fetch,
    calls,
    /** Queue responses (or errors) for the next requests to `METHOD /path`. */
    script(key: string, ...responses: (Response | Error | (() => Response | Error))[]) {
      overrides.set(key, responses);
    },
    json,
    on: (path: string) => calls.filter((c) => c.path.startsWith(path)),
  };
}

export const instant = async () => undefined;
const sdks: Sdk[] = [];

export async function start(
  api: ReturnType<typeof fakeApi>,
  over: Partial<SdkOptions> = {},
): Promise<Sdk> {
  const sdk = createSdk({
    siteKey: 'sk_test_site',
    apiBase: API,
    fetch: api.fetch,
    sleep: instant,
    ...over,
  });
  sdks.push(sdk);
  await sdk.ready;
  return sdk;
}

export function reset() {
  // Newest first: each blocker restores the prototype it found.
  for (const s of sdks.splice(0).reverse()) s.destroy();
  document.body.replaceChildren();
  document.head.replaceChildren();
  for (const part of document.cookie.split(';')) {
    const name = part.trim().split('=')[0];
    if (name) document.cookie = `${name}=; Max-Age=0; Path=/`;
  }
  localStorage.clear();
  delete (window as { dpdp?: unknown }).dpdp;
  delete (window as { dpdpQueue?: unknown }).dpdpQueue;
}

export const buttonByText = (text: string, within: ParentNode = document) =>
  Array.from(within.querySelectorAll('button')).find(
    (b) => b.textContent === text && !b.closest('[hidden]'),
  ) as HTMLButtonElement;

export const cookieNames = () =>
  document.cookie
    .split(';')
    .map((c) => c.trim().split('=')[0])
    .filter(Boolean)
    .sort();
