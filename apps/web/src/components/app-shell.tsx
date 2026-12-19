import { Badge } from '@dpdp/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Brand } from '@/components/brand';
import { SignOutButton } from '@/components/sign-out-button';
import { ROLE_LABELS } from '@/lib/format';
import { roleMay } from '@/lib/role-hints';
import type { Workspace } from '@/lib/session';

/** `module`: shown only to roles the API grants it to (cosmetic: every page still asks the API). */
const NAV: {
  href: string;
  label: string;
  module?: [Parameters<typeof roleMay>[1], Parameters<typeof roleMay>[2]];
}[] = [
  { href: '/workspace', label: 'Home' },
  { href: '/compliance', label: 'Compliance' },
  { href: '/consent/applications', label: 'Applications', module: ['manage', 'tenant_admin'] },
  { href: '/consent/purposes', label: 'Purposes', module: ['read', 'consent'] },
  { href: '/consent/notices', label: 'Notices', module: ['read', 'notices'] },
  { href: '/privacy/centre', label: 'Privacy centre', module: ['manage', 'tenant_admin'] },
  { href: '/privacy/requests', label: 'Requests', module: ['read', 'privacy_requests'] },
  { href: '/privacy/grievances', label: 'Grievances', module: ['read', 'grievances'] },
  { href: '/consent/webhooks', label: 'Webhooks', module: ['manage', 'tenant_admin'] },
  { href: '/reports', label: 'Reports' },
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
        <nav
          aria-label="Workspace"
          className="mx-auto flex max-w-5xl flex-wrap gap-1 px-4 pb-1 text-sm"
        >
          {NAV.filter((item) => !item.module || roleMay(membership.role, ...item.module)).map(
            (item) => (
              <Link
                key={item.href}
                href={item.href}
                className="rounded-md px-3 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                {item.label}
              </Link>
            ),
          )}
        </nav>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-6">{children}</main>
    </div>
  );
}
