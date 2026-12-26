/**
 * A page answers with the API's status, never a guess. When the API did not return a page's data:
 *
 * - 403 -> HTTP 403 (forbidden(), the access-denied notice);
 * - 404 -> HTTP 404 (notFound(), the not-found page);
 * - a 5xx, or no answer at all (the in-process call threw) -> an error, which Next answers with HTTP 500
 *   and the error page. Never the "no access" notice, never a 403.
 *
 * Next reads the status from the digest of what a page throws: `NEXT_HTTP_ERROR_FALLBACK;403|404` for
 * forbidden() / notFound(), `NEXT_REDIRECT;…` for redirect(); anything without such a digest is a 500.
 * The browser-level proof of the 403/404 mapping is e2e/status-codes.spec.ts; a 5xx cannot be caused
 * on demand from a browser, so it is proved here, page by page, on the real page components.
 */
import { isValidElement, type ReactNode } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SOURCE_LOCALE, messagesFor, webTranslator } from '../src/i18n/config';

vi.mock('server-only', () => ({}));
vi.mock('@/i18n/server', () => ({
  getT: async () => webTranslator(SOURCE_LOCALE, messagesFor(SOURCE_LOCALE)),
}));

const UUID = '01900000-0000-7000-8000-000000000001';
const me = {
  user: { id: UUID, name: 'Synthetic Admin', email: 'admin@example.test' },
  platform_role: 'SUPER_ADMIN',
  session: { email_verified: true, two_factor_enabled: true, mfa_verified: true },
  memberships: [
    { tenant_id: UUID, role: 'CLIENT_ADMIN', tenant: { id: UUID, name: 'T', slug: 't' } },
  ],
};
vi.mock('@/lib/session', () => ({
  getMe: async () => me,
  requireMe: async () => me,
  requireStaff: async () => me,
  requireWorkspace: async () => ({ me, membership: me.memberships[0] }),
}));

/** What the mocked API answers: every call fails the same way, except the compliance bootstrap reads. */
type Failure = { status: number } | { network: true };
let failure: Failure = { status: 500 };
const COMPLIANCE_READY: Record<string, unknown> = {
  '/api/v1/compliance/catalogue': { data: [{ id: UUID }] },
  '/api/v1/assessments?limit=1': { data: [{ id: UUID }] },
};
let complianceReady = false;
/** When set, answers every call instead (the cursor tests below). */
let answer: ((path: string) => unknown) | null = null;
vi.mock('@/lib/api', () => ({
  api: vi.fn(async (_method: string, path: string) => {
    if (answer) return answer(path);
    if (complianceReady && path in COMPLIANCE_READY) {
      return { status: 200, ok: true, data: COMPLIANCE_READY[path], error: null };
    }
    if ('network' in failure) throw new TypeError('fetch failed');
    return {
      status: failure.status,
      ok: false,
      data: null,
      error: { code: failure.status >= 500 ? 'internal' : 'x', message: 'raw API text' },
    };
  }),
}));

const { failPage, PageDataUnavailable } = await import('../src/lib/page-status');
const { api } = await import('../src/lib/api');
const { AccessDenied } = await import('../src/components/access-denied');
const { LoadError } = await import('../src/components/consent/page-bits');

/**
 * Render what a page returned, as far as this test needs: a page may return <LoadError/> or
 * <AccessDenied/> as an element, which decides the status only when React renders it. Those two are
 * invoked wherever they appear in the tree; everything else is only walked through.
 */
async function renderFailures(node: ReactNode): Promise<void> {
  if (Array.isArray(node)) {
    for (const child of node) await renderFailures(child);
    return;
  }
  if (!isValidElement(node)) return;
  const element = node as { type: unknown; props: { children?: ReactNode } };
  if (element.type === LoadError || element.type === AccessDenied) {
    await (element.type as (p: unknown) => unknown)(element.props);
  }
  await renderFailures(element.props.children);
}

beforeAll(() => {
  // What `experimental.authInterrupts: true` in next.config.ts defines in the build (forbidden()).
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
});

/** How the page ended: Next's HTTP status for what it threw, or 'rendered' if it returned. */
async function outcome(run: () => unknown): Promise<string | number> {
  try {
    await renderFailures((await run()) as ReactNode);
    return 'rendered';
  } catch (error) {
    const digest = (error as { digest?: unknown }).digest;
    if (typeof digest === 'string') {
      if (digest.startsWith('NEXT_HTTP_ERROR_FALLBACK;')) return Number(digest.split(';')[1]);
      if (digest.startsWith('NEXT_REDIRECT;')) return `redirect ${digest.split(';')[2]}`;
      throw error;
    }
    return 500; // an ordinary error: Next renders the error page with HTTP 500
  }
}

describe('failPage', () => {
  it.each([
    [404, 404],
    [403, 403],
    [401, 'redirect /sign-in'],
    [500, 500],
    [502, 500],
    [503, 500],
    [504, 500],
    [400, 500],
    [409, 500],
    [429, 500],
  ])('an API %s makes the page answer %s', async (status, expected) => {
    expect(await outcome(() => failPage({ status, error: { code: 'x' } }))).toBe(expected);
  });

  it('throws an error with the status and code only, not the API text', () => {
    let thrown: unknown;
    try {
      failPage({ status: 503, error: { code: 'unavailable' } });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(PageDataUnavailable);
    expect((thrown as Error).message).toBe('api_503_unavailable');
    expect((thrown as { digest?: unknown }).digest).toBeUndefined();
  });
});

// ---- Every page that used to turn "no data" into the no-access view, or into a sentence on a 200 ----

type PageModule = { default: (props: never) => unknown };
const props = {
  params: Promise.resolve({ id: UUID }),
  searchParams: Promise.resolve({}),
  children: null,
} as never;

/** [page, how a 403 from the API ends, needs the compliance bootstrap to succeed] */
const PAGES: [string, () => Promise<PageModule>, number, boolean?][] = [
  ['compliance layout', () => import('../src/app/(app)/compliance/layout'), 403],
  ['compliance assessment', () => import('../src/app/(app)/compliance/assessment/page'), 403, true],
  ['compliance controls', () => import('../src/app/(app)/compliance/controls/page'), 403, true],
  ['compliance readiness', () => import('../src/app/(app)/compliance/readiness/page'), 403, true],
  ['compliance tasks', () => import('../src/app/(app)/compliance/tasks/page'), 403, true],
  ['governance audits', () => import('../src/app/(app)/governance/audits/page'), 403],
  ['governance breach', () => import('../src/app/(app)/governance/breach/page'), 403],
  ['governance incident', () => import('../src/app/(app)/governance/breach/[id]/page'), 403],
  ['governance erasure', () => import('../src/app/(app)/governance/erasure/page'), 403],
  ['governance evidence', () => import('../src/app/(app)/governance/evidence/page'), 403],
  ['governance review', () => import('../src/app/(app)/governance/evidence/review/page'), 403],
  ['governance inventory', () => import('../src/app/(app)/governance/inventory/page'), 403],
  ['governance asset', () => import('../src/app/(app)/governance/inventory/[id]/page'), 403],
  ['governance retention', () => import('../src/app/(app)/governance/retention/page'), 403],
  ['governance ropa', () => import('../src/app/(app)/governance/ropa/page'), 403],
  ['governance vendors', () => import('../src/app/(app)/governance/vendors/page'), 403],
  ['documents', () => import('../src/app/(app)/documents/page'), 403],
  // Someone else's document, or one the role may not read, stays a 404 that reveals nothing.
  ['document', () => import('../src/app/(app)/documents/[id]/page'), 404],
  ['new document', () => import('../src/app/(app)/documents/new/page'), 403],
  ['reports', () => import('../src/app/(app)/reports/page'), 403],
  ['languages', () => import('../src/app/(app)/settings/languages/page'), 403],
  ['subscription', () => import('../src/app/(app)/settings/subscription/page'), 403],
  ['support access', () => import('../src/app/(app)/settings/support-access/page'), 403],
  ['team', () => import('../src/app/(app)/settings/team/page'), 403],
  // Through LoadError, which every consent and privacy screen uses.
  ['consent webhooks', () => import('../src/app/(app)/consent/webhooks/page'), 403],
  ['consent notices', () => import('../src/app/(app)/consent/notices/page'), 403],
  ['consent purposes', () => import('../src/app/(app)/consent/purposes/page'), 403],
  ['privacy requests', () => import('../src/app/(app)/privacy/requests/page'), 403],
  ['privacy grievance', () => import('../src/app/(app)/privacy/grievances/[id]/page'), 403],
  // The staff console (non-staff never get this far: the admin layout answers 404 first).
  ['admin tenants', () => import('../src/app/admin/page'), 403],
  ['admin tenant', () => import('../src/app/admin/tenants/[id]/page'), 403],
  ['admin catalogues', () => import('../src/app/admin/catalogues/page'), 403],
  ['admin catalogue', () => import('../src/app/admin/catalogues/[id]/page'), 403],
  ['admin templates', () => import('../src/app/admin/templates/page'), 403],
];

describe('pages follow the API status', () => {
  beforeEach(() => {
    complianceReady = false;
  });

  it.each(PAGES)('%s: a 5xx or no answer is HTTP 500, never 403', async (_n, load, _f, ready) => {
    const Page = (await load()).default;
    for (const f of [{ status: 503 }, { status: 500 }, { network: true }] as Failure[]) {
      failure = f;
      complianceReady = !!ready;
      expect(await outcome(() => Page(props)), JSON.stringify(f)).toBe(500);
    }
  });

  it.each(PAGES)('%s: a 403 and a 404 keep their meaning', async (_n, load, on403, ready) => {
    const Page = (await load()).default;
    complianceReady = !!ready;
    failure = { status: 403 };
    expect(await outcome(() => Page(props))).toBe(on403);
    failure = { status: 404 };
    expect(await outcome(() => Page(props))).toBe(404);
  });
});

describe('staff tenant list: a cursor from the address bar', () => {
  // The API as it behaves: a cursor that is not a UUID is refused with 400 invalid_query.
  const tenantsApi = (path: string) => {
    const cursor = new URL(path, 'http://x').searchParams.get('cursor');
    if (cursor !== null && !/^[0-9a-f-]{36}$/i.test(cursor)) {
      return {
        status: 400,
        ok: false,
        data: null,
        error: { code: 'invalid_query', message: 'raw' },
      };
    }
    return { status: 200, ok: true, data: { data: [], next_cursor: null }, error: null };
  };
  const sentCursor = () => {
    const call = vi.mocked(api).mock.calls.at(-1)!;
    return new URL(String(call[1]), 'http://x').searchParams.get('cursor');
  };
  const open = async (cursor: string | undefined) => {
    const Page = (await import('../src/app/admin/page')).default as (p: never) => unknown;
    answer = tenantsApi;
    try {
      return await outcome(() => Page({ searchParams: Promise.resolve({ cursor }) } as never));
    } finally {
      answer = null;
    }
  };

  it.each(['not-a-uuid', "1' OR '1'='1", '0190000-0000', '%00', `${UUID}x`])(
    'a malformed cursor (%s) is dropped: the first page, never a 500',
    async (cursor) => {
      expect(await open(cursor)).toBe('rendered');
      expect(sentCursor()).toBeNull();
    },
  );

  it('a well-formed cursor is passed on', async () => {
    expect(await open(UUID)).toBe('rendered');
    expect(sentCursor()).toBe(UUID);
  });
});
