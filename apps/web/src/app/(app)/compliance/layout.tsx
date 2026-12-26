import { Alert, EmptyState } from '@dpdp/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { getT } from '@/i18n/server';
import { loadCompliance } from '@/lib/compliance';
import { failPage } from '@/lib/page-status';

const TABS = [
  { href: '/compliance', key: 'compliance.tabs.overview' },
  { href: '/compliance/assessment', key: 'compliance.tabs.assessment' },
  { href: '/compliance/controls', key: 'compliance.tabs.controls' },
  { href: '/compliance/tasks', key: 'compliance.tabs.tasks' },
  { href: '/compliance/readiness', key: 'compliance.tabs.readiness' },
];

export default async function ComplianceLayout({ children }: { children: ReactNode }) {
  const compliance = await loadCompliance();
  const t = await getT();

  // Without an approved catalogue there is nothing to assess against: say so and show nothing else.
  if (compliance.state === 'no_catalogue') {
    return (
      <EmptyState title={t('compliance.noCatalogueTitle')} className="mt-4">
        <span data-testid="no-catalogue">{t('compliance.noCatalogueBody')}</span>
      </EmptyState>
    );
  }
  if (compliance.state === 'unavailable') {
    if (compliance.code !== 'entitlement_required') {
      failPage({
        status: compliance.status,
        error: compliance.code ? { code: compliance.code } : null,
      });
    }
    return (
      <Alert variant="warning" data-testid="module-not-in-plan">
        {t('compliance.notInPlan')}
      </Alert>
    );
  }

  return (
    <div className="grid gap-4">
      <nav aria-label={t('nav.compliance')} className="flex flex-wrap gap-1 border-b pb-2 text-sm">
        {TABS.map((tab) => (
          <Link
            key={tab.href}
            href={tab.href}
            className="rounded-md px-3 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            {t(tab.key)}
          </Link>
        ))}
      </nav>
      {children}
    </div>
  );
}
