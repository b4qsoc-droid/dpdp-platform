import { Badge } from '@dpdp/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Brand } from '@/components/brand';
import { SignOutButton } from '@/components/sign-out-button';
import { getT } from '@/i18n/server';
import { roleLabel } from '@/lib/format';
import { governanceReadable, roleMay } from '@/lib/role-hints';
import type { Workspace } from '@/lib/session';

/**
 * `module`: shown only to roles the API grants it to; `show`: a custom rule. Cosmetic: every page still
 * asks the API. The D2 admin screens (applications, developer centre, privacy centre, webhooks) need
 * `manage` on consent (CLIENT_ADMIN and PRIVACY_OFFICER), never `manage` on tenant_admin.
 */
type NavItem = {
  href: string;
  key: string;
  module?: [Parameters<typeof roleMay>[1], Parameters<typeof roleMay>[2]];
  show?: (role: Workspace['membership']['role']) => boolean;
};

const NAV: NavItem[] = [
  { href: '/workspace', key: 'nav.home' },
  { href: '/compliance', key: 'nav.compliance' },
  { href: '/governance', key: 'nav.governance', show: governanceReadable },
  { href: '/documents', key: 'nav.documents' },
  { href: '/consent/applications', key: 'nav.applications', module: ['manage', 'consent'] },
  { href: '/consent/purposes', key: 'nav.purposes', module: ['read', 'consent'] },
  { href: '/consent/notices', key: 'nav.notices', module: ['read', 'notices'] },
  { href: '/consent/ledger', key: 'nav.ledger', module: ['read', 'consent'] },
  { href: '/consent/imports', key: 'nav.imports', module: ['create', 'consent'] },
  { href: '/consent/developers', key: 'nav.developers', module: ['manage', 'consent'] },
  { href: '/privacy/centre', key: 'nav.privacyCentre', module: ['manage', 'consent'] },
  { href: '/privacy/requests', key: 'nav.requests', module: ['read', 'privacy_requests'] },
  { href: '/privacy/grievances', key: 'nav.grievances', module: ['read', 'grievances'] },
  { href: '/consent/webhooks', key: 'nav.webhooks', module: ['manage', 'consent'] },
  { href: '/reports', key: 'nav.reports' },
  { href: '/settings/team', key: 'nav.team' },
  { href: '/settings/languages', key: 'nav.languages' },
  { href: '/settings/subscription', key: 'nav.plan' },
  { href: '/settings/support-access', key: 'nav.supportAccess' },
];

export async function AppShell({
  workspace,
  children,
}: {
  workspace: Workspace;
  children: ReactNode;
}) {
  const { me, membership } = workspace;
  const t = await getT();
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
              <Badge variant="destructive">{t('shell.suspended')}</Badge>
            ) : null}
          </div>
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Badge variant="secondary">{roleLabel(t, membership.role)}</Badge>
            <span className="hidden sm:inline" data-testid="signed-in-as">
              {me.user.email}
            </span>
            <SignOutButton />
          </div>
        </div>
        <nav
          aria-label={t('shell.navLabel')}
          className="mx-auto flex max-w-5xl flex-wrap gap-1 px-4 pb-1 text-sm"
        >
          {NAV.filter(
            (item) =>
              (!item.module || roleMay(membership.role, ...item.module)) &&
              (item.show?.(membership.role) ?? true),
          ).map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="rounded-md px-3 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              {t(item.key)}
            </Link>
          ))}
        </nav>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-6">{children}</main>
    </div>
  );
}
