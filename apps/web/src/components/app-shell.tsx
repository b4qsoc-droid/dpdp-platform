import { Badge } from '@dpdp/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Brand } from '@/components/brand';
import { SignOutButton } from '@/components/sign-out-button';
import { ROLE_LABELS } from '@/lib/format';
import { roleMay } from '@/lib/role-hints';
import type { Workspace } from '@/lib/session';

type NavItem = {
  href: string;
  label: string;
  show?: (role: Workspace['membership']['role']) => boolean;
};

/** Governance holds the data inventory, RoPA and evidence: shown to roles that may read them. */
function governanceVisible(role: Workspace['membership']['role']) {
  return roleMay(role, 'read', 'ropa') || roleMay(role, 'read', 'evidence');
}

const NAV: NavItem[] = [
  { href: '/workspace', label: 'Home' },
  { href: '/compliance', label: 'Compliance' },
  { href: '/governance', label: 'Governance', show: governanceVisible },
  { href: '/settings/team', label: 'Team' },
  { href: '/settings/subscription', label: 'Plan' },
  { href: '/settings/support-access', label: 'Support access' },
];

export function AppShell({ workspace, children }: { workspace: Workspace; children: ReactNode }) {
  const { me, membership } = workspace;
  return (
    <div className="min-h-screen">
      <header className="border-b bg-card">
        <div className="mx-auto flex h-12 max-w-5xl items-center justify-between gap-4 px-4">
          <div className="flex items-center gap-4">
            <Brand href="/workspace" />
            <span className="text-sm font-medium" data-testid="workspace-name">
              {membership.tenant_name}
            </span>
            {membership.tenant_status === 'SUSPENDED' ? (
              <Badge variant="destructive">Suspended</Badge>
            ) : null}
          </div>
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Badge variant="secondary">{ROLE_LABELS[membership.role] ?? membership.role}</Badge>
            <span className="hidden sm:inline" data-testid="signed-in-as">
              {me.user.email}
            </span>
            <SignOutButton />
          </div>
        </div>
        <nav aria-label="Workspace" className="mx-auto flex max-w-5xl gap-1 px-4 pb-1 text-sm">
          {NAV.filter((item) => item.show?.(membership.role) ?? true).map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="rounded-md px-3 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              {item.label}
            </Link>
          ))}
        </nav>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-6">{children}</main>
    </div>
  );
}
