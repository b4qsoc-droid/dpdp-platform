import Link from 'next/link';
import type { ReactNode } from 'react';
import { AccessDenied } from '@/components/access-denied';
import { getT } from '@/i18n/server';
import { governanceReadable } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';

const TABS = [
  { href: '/governance/inventory', key: 'governance.tabs.inventory' },
  { href: '/governance/ropa', key: 'governance.tabs.ropa' },
  { href: '/governance/evidence', key: 'governance.tabs.evidence' },
  { href: '/governance/evidence/review', key: 'governance.tabs.evidenceReview' },
  { href: '/governance/breach', key: 'governance.tabs.breach' },
  { href: '/governance/retention', key: 'governance.tabs.retention' },
  { href: '/governance/erasure', key: 'governance.tabs.erasure' },
  { href: '/governance/vendors', key: 'governance.tabs.vendors' },
  { href: '/governance/audits', key: 'governance.tabs.audits' },
];

export default async function GovernanceLayout({ children }: { children: ReactNode }) {
  const { membership } = await requireWorkspace();
  const t = await getT();
  if (!governanceReadable(membership.role)) {
    return <AccessDenied what={t('governance.theModule')} />;
  }
  return (
    <div className="grid gap-4">
      <nav aria-label={t('nav.governance')} className="flex flex-wrap gap-1 border-b pb-2 text-sm">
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
