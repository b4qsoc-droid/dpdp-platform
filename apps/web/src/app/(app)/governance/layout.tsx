import Link from 'next/link';
import type { ReactNode } from 'react';
import { AccessDenied } from '@/components/access-denied';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';

const TABS = [
  { href: '/governance/inventory', label: 'Data inventory' },
  { href: '/governance/ropa', label: 'RoPA' },
  { href: '/governance/evidence', label: 'Evidence' },
  { href: '/governance/evidence/review', label: 'Evidence review' },
];

export default async function GovernanceLayout({ children }: { children: ReactNode }) {
  const { membership } = await requireWorkspace();
  const role = membership.role;
  if (!roleMay(role, 'read', 'ropa') && !roleMay(role, 'read', 'evidence')) {
    return <AccessDenied what="data governance" />;
  }
  return (
    <div className="grid gap-4">
      <nav aria-label="Governance" className="flex flex-wrap gap-1 border-b pb-2 text-sm">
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
