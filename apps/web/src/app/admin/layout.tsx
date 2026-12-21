import { Badge } from '@dpdp/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Brand } from '@/components/brand';
import { SignOutButton } from '@/components/sign-out-button';
import { getT } from '@/i18n/server';
import { requireStaff } from '@/lib/session';

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const me = await requireStaff();
  const t = await getT();
  return (
    <div className="min-h-screen">
      <header className="border-b bg-card">
        <div className="mx-auto flex h-12 max-w-5xl items-center justify-between px-4">
          <div className="flex items-center gap-3">
            <Brand href="/admin" />
            <Badge variant="outline">{t('admin.console')}</Badge>
            <nav aria-label={t('admin.console')} className="flex gap-1 text-sm">
              <Link
                href="/admin"
                className="rounded-md px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                {t('admin.nav.tenants')}
              </Link>
              <Link
                href="/admin/templates"
                className="rounded-md px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                {t('admin.nav.templates')}
              </Link>
              <Link
                href="/admin/catalogues"
                className="rounded-md px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                {t('admin.nav.catalogues')}
              </Link>
            </nav>
          </div>
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Badge variant="secondary" data-testid="platform-role">
              {me.platform_role}
            </Badge>
            <span className="hidden sm:inline" data-testid="signed-in-as">
              {me.user.email}
            </span>
            <SignOutButton />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-6">{children}</main>
    </div>
  );
}
