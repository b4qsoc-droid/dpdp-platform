import { Badge } from '@dpdp/ui';
import type { ReactNode } from 'react';
import { Brand } from '@/components/brand';
import { SignOutButton } from '@/components/sign-out-button';
import { requireStaff } from '@/lib/session';

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const me = await requireStaff();
  return (
    <div className="min-h-screen">
      <header className="border-b bg-card">
        <div className="mx-auto flex h-12 max-w-5xl items-center justify-between px-4">
          <div className="flex items-center gap-3">
            <Brand href="/admin" />
            <Badge variant="outline">Platform console</Badge>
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
