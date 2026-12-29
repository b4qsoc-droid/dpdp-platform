import { Badge, Building2 } from '@dpdp/ui';
import type { ReactNode } from 'react';
import { Brand } from '@/components/brand';
import { ShellFrame, type NavIcon, type ShellNavGroup } from '@/components/shell-frame';
import { ThemeToggle } from '@/components/theme-toggle';
import { UserMenu } from '@/components/user-menu';
import { getT } from '@/i18n/server';
import { roleLabel } from '@/lib/format';
import { departmentOwnerCanOpen, governanceReadable, roleMay } from '@/lib/role-hints';
import type { Workspace } from '@/lib/session';

/**
 * `module`: shown only to roles the API grants it to; `show`: a custom rule. Cosmetic: every page still
 * asks the API.
 */
type NavItem = {
  href: string;
  key: string;
  icon: NavIcon;
  module?: [Parameters<typeof roleMay>[1], Parameters<typeof roleMay>[2]];
  show?: (role: Workspace['membership']['role']) => boolean;
};

/** Sidebar groups. A group whose links are all hidden for the role is left out. */
const NAV: Array<{ key: string | null; items: NavItem[] }> = [
  { key: null, items: [{ href: '/workspace', key: 'nav.home', icon: 'home' }] },
  {
    key: 'nav.groups.compliance',
    items: [
      {
        href: '/compliance',
        key: 'nav.compliance',
        icon: 'compliance',
        show: departmentOwnerCanOpen,
      },
      { href: '/reports', key: 'nav.reports', icon: 'reports', show: departmentOwnerCanOpen },
    ],
  },
  {
    key: 'nav.groups.governance',
    items: [
      { href: '/governance', key: 'nav.governance', icon: 'governance', show: governanceReadable },
      { href: '/documents', key: 'nav.documents', icon: 'documents' },
    ],
  },
  {
    key: 'nav.groups.consentPrivacy',
    items: [
      {
        href: '/consent/applications',
        key: 'nav.applications',
        icon: 'applications',
        module: ['manage', 'consent'],
      },
      {
        href: '/consent/purposes',
        key: 'nav.purposes',
        icon: 'purposes',
        module: ['read', 'consent'],
      },
      {
        href: '/consent/notices',
        key: 'nav.notices',
        icon: 'notices',
        module: ['read', 'notices'],
      },
      { href: '/consent/ledger', key: 'nav.ledger', icon: 'ledger', module: ['read', 'consent'] },
      {
        href: '/consent/imports',
        key: 'nav.imports',
        icon: 'imports',
        module: ['create', 'consent'],
      },
      {
        href: '/consent/developers',
        key: 'nav.developers',
        icon: 'developers',
        module: ['manage', 'consent'],
      },
      {
        href: '/privacy/centre',
        key: 'nav.privacyCentre',
        icon: 'privacyCentre',
        module: ['manage', 'consent'],
      },
      {
        href: '/privacy/requests',
        key: 'nav.requests',
        icon: 'requests',
        module: ['read', 'privacy_requests'],
      },
      {
        href: '/privacy/grievances',
        key: 'nav.grievances',
        icon: 'grievances',
        module: ['read', 'grievances'],
      },
      {
        href: '/consent/webhooks',
        key: 'nav.webhooks',
        icon: 'webhooks',
        module: ['manage', 'consent'],
      },
    ],
  },
  {
    key: 'nav.groups.settings',
    items: [
      { href: '/settings/team', key: 'nav.team', icon: 'team', show: departmentOwnerCanOpen },
      {
        href: '/settings/languages',
        key: 'nav.languages',
        icon: 'languages',
        show: departmentOwnerCanOpen,
      },
      {
        href: '/settings/subscription',
        key: 'nav.plan',
        icon: 'plan',
        show: departmentOwnerCanOpen,
      },
      {
        href: '/settings/support-access',
        key: 'nav.supportAccess',
        icon: 'supportAccess',
        show: departmentOwnerCanOpen,
      },
    ],
  },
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
  const visible = (item: NavItem) =>
    (!item.module || roleMay(membership.role, ...item.module)) &&
    (item.show?.(membership.role) ?? true);

  const groups: ShellNavGroup[] = NAV.map((group) => ({
    label: group.key ? t(group.key) : null,
    items: group.items
      .filter(visible)
      .map((item) => ({ href: item.href, label: t(item.key), icon: item.icon })),
  })).filter((group) => group.items.length > 0);
  // Platform staff: the same test the console's own guard starts with (requireStaff); the console
  // still checks the role and the second factor itself.
  if (me.platform_role) {
    groups.push({
      label: t('nav.groups.admin'),
      items: [{ href: '/admin', label: t('admin.console'), icon: 'admin' }],
    });
  }

  return (
    <ShellFrame
      brand={<Brand href="/workspace" />}
      navLabel={t('shell.navLabel')}
      groups={groups}
      topBar={
        <>
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Building2
              className="hidden size-4 shrink-0 text-muted-foreground sm:block"
              aria-hidden="true"
            />
            <span
              className="truncate font-heading text-sm font-semibold text-foreground"
              data-testid="workspace-name"
            >
              {membership.tenant_name}
            </span>
            {membership.tenant_status === 'SUSPENDED' ? (
              <Badge variant="destructive">{t('shell.suspended')}</Badge>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Badge variant="secondary" className="hidden md:inline-flex">
              {roleLabel(t, membership.role)}
            </Badge>
            <ThemeToggle className="hidden sm:inline-flex" />
            <UserMenu
              email={me.user.email}
              badge={<Badge variant="secondary">{roleLabel(t, membership.role)}</Badge>}
              mobileFooter={<ThemeToggle />}
            />
          </div>
        </>
      }
    >
      {children}
    </ShellFrame>
  );
}
