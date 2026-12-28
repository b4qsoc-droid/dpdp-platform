import { Badge } from '@dpdp/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Brand } from '@/components/brand';
import { SignOutButton } from '@/components/sign-out-button';
import { ThemeToggle } from '@/components/theme-toggle';
import { getT } from '@/i18n/server';
import { platformRoleLabel } from '@/lib/format';
import { requireStaff } from '@/lib/session';

const LINK =
  'rounded-lg px-3 py-1.5 font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground';

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const me = await requireStaff();
  const t = await getT();
  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-20 border-b bg-card/90 backdrop-blur supports-[backdrop-filter]:bg-card/80">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-center gap-3">
            <Brand href="/admin" />
            <Badge variant="outline">{t('admin.console')}</Badge>
          </div>
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Badge variant="secondary" data-testid="platform-role">
              {me.platform_role ? platformRoleLabel(t, me.platform_role) : null}
            </Badge>
            <span className="hidden max-w-56 truncate sm:inline" data-testid="signed-in-as">
              {me.user.email}
            </span>
            <ThemeToggle />
            <SignOutButton />
          </div>
          <nav aria-label={t('admin.console')} className="flex w-full flex-wrap gap-1 text-sm">
            <Link href="/admin" className={LINK}>
              {t('admin.nav.tenants')}
            </Link>
            <Link href="/admin/templates" className={LINK}>
              {t('admin.nav.templates')}
            </Link>
            <Link href="/admin/catalogues" className={LINK}>
              {t('admin.nav.catalogues')}
            </Link>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">{children}</main>
    </div>
  );
}
