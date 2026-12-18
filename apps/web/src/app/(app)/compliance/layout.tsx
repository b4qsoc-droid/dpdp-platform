import { Alert, EmptyState } from '@dpdp/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { AccessDenied } from '@/components/access-denied';
import { loadCompliance } from '@/lib/compliance';

const TABS = [
  { href: '/compliance', label: 'Overview' },
  { href: '/compliance/assessment', label: 'Assessment' },
  { href: '/compliance/controls', label: 'Controls' },
  { href: '/compliance/tasks', label: 'Tasks' },
  { href: '/compliance/readiness', label: 'Readiness' },
];

export default async function ComplianceLayout({ children }: { children: ReactNode }) {
  const compliance = await loadCompliance();

  // Without an approved catalogue there is nothing to assess against: say so and show nothing else.
  if (compliance.state === 'no_catalogue') {
    return (
      <EmptyState title="No approved catalogue loaded yet" className="mt-4">
        <span data-testid="no-catalogue">
          Compliance assessments start from a catalogue that the platform&apos;s GRC owner has
          approved. None has been loaded yet, so there are no questions, controls, tasks or
          readiness figures to show.
        </span>
      </EmptyState>
    );
  }
  if (compliance.state === 'denied') {
    return compliance.code === 'entitlement_required' ? (
      <Alert variant="warning" data-testid="module-not-in-plan">
        The compliance module is not part of this workspace&apos;s plan.
      </Alert>
    ) : (
      <AccessDenied what="the compliance module" />
    );
  }

  return (
    <div className="grid gap-4">
      <nav aria-label="Compliance" className="flex flex-wrap gap-1 border-b pb-2 text-sm">
        {TABS.map((tab) => (
          <Link
            key={tab.href}
            href={tab.href}
            className="rounded-md px-3 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            {tab.label}
          </Link>
        ))}
      </nav>
      {children}
    </div>
  );
}
