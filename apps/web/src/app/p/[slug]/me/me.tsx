'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { loadSession, type PortalPurpose } from '@/lib/portal-client';
import { S } from '@/lib/portal-strings';
import { ConsentsPanel, GrievancesPanel, RequestsPanel } from './panels';

type Tab = 'consents' | 'requests' | 'grievances';

const NEEDS: Record<Tab, { purpose: PortalPurpose; what: string }> = {
  consents: { purpose: 'manage_consent', what: S.me.tabs.consents.toLowerCase() },
  requests: { purpose: 'privacy_request', what: S.me.tabs.requests.toLowerCase() },
  grievances: { purpose: 'grievance', what: S.me.tabs.grievances.toLowerCase() },
};

/**
 * The visitor's own information. A verification is for one purpose only (consent, requests or
 * grievances), so each tab asks for its own email check; the server enforces that, this only explains it.
 */
export function Me({ slug, tab }: { slug: string; tab: Tab }) {
  const [state, setState] = useState<'loading' | 'ready' | 'verify'>('loading');

  useEffect(() => {
    const session = loadSession(slug);
    setState(session?.purpose === NEEDS[tab].purpose ? 'ready' : 'verify');
  }, [slug, tab]);

  return (
    <div className="grid gap-4">
      <h1 className="text-2xl font-semibold">{S.me.title}</h1>
      <nav aria-label={S.me.title} className="flex flex-wrap gap-2 text-sm">
        {(Object.keys(S.me.tabs) as Tab[]).map((t) => (
          <Link
            key={t}
            href={`/p/${slug}/me?tab=${t}`}
            aria-current={t === tab ? 'page' : undefined}
            className={`rounded-md border px-3 py-1.5 ${t === tab ? 'bg-primary text-primary-foreground' : 'bg-card'}`}
          >
            {S.me.tabs[t]}
          </Link>
        ))}
      </nav>
      <p className="text-xs text-muted-foreground">{S.me.sessionNote}</p>
      {state === 'loading' ? (
        <p role="status">{S.me.loading}</p>
      ) : state === 'verify' ? (
        <div className="grid gap-2" data-testid="needs-verify">
          <p>{S.me.needVerify(NEEDS[tab].what)}</p>
          <Link
            className="text-primary underline"
            href={`/p/${slug}/verify?purpose=${NEEDS[tab].purpose}`}
          >
            {S.me.verifyLink}
          </Link>
        </div>
      ) : tab === 'consents' ? (
        <ConsentsPanel slug={slug} />
      ) : tab === 'requests' ? (
        <RequestsPanel slug={slug} />
      ) : (
        <GrievancesPanel slug={slug} />
      )}
    </div>
  );
}
