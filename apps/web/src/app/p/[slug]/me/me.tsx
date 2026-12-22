'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { loadSession, type PortalPurpose } from '@/lib/portal-client';
import { ConsentsPanel, GrievancesPanel, RequestsPanel } from './panels';
import { useT } from '@/i18n/client';

type Tab = 'consents' | 'requests' | 'grievances';

const TABS: Tab[] = ['consents', 'requests', 'grievances'];
const NEEDS: Record<Tab, PortalPurpose> = {
  consents: 'manage_consent',
  requests: 'privacy_request',
  grievances: 'grievance',
};

/**
 * The visitor's own information. A verification is for one purpose only (consent, requests or
 * grievances), so each tab asks for its own email check; the server enforces that, this only explains it.
 */
export function Me({ slug, tab }: { slug: string; tab: Tab }) {
  const t = useT();
  const [state, setState] = useState<'loading' | 'ready' | 'verify'>('loading');

  useEffect(() => {
    const session = loadSession(slug);
    setState(session?.purpose === NEEDS[tab] ? 'ready' : 'verify');
  }, [slug, tab]);

  return (
    <div className="grid gap-4">
      <h1 className="text-2xl font-semibold">{t('portal.me.title')}</h1>
      <nav aria-label={t('portal.me.title')} className="flex flex-wrap gap-2 text-sm">
        {TABS.map((id) => (
          <Link
            key={id}
            href={`/p/${slug}/me?tab=${id}`}
            aria-current={id === tab ? 'page' : undefined}
            className={`rounded-full border px-4 py-1.5 font-medium transition-colors ${id === tab ? 'border-primary bg-primary text-primary-foreground' : 'bg-card hover:bg-muted'}`}
          >
            {t(`portal.me.tabs.${id}`)}
          </Link>
        ))}
      </nav>
      <p className="text-xs text-muted-foreground">{t('portal.me.sessionNote')}</p>
      {state === 'loading' ? (
        <p role="status">{t('portal.me.loading')}</p>
      ) : state === 'verify' ? (
        <div className="grid gap-2" data-testid="needs-verify">
          <p>{t('portal.me.needVerify', { what: t(`portal.me.tabs.${tab}`).toLowerCase() })}</p>
          <Link className="text-primary underline" href={`/p/${slug}/verify?purpose=${NEEDS[tab]}`}>
            {t('portal.me.verifyLink')}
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
