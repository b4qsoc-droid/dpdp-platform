import type { ReactNode } from 'react';
import { Brand } from '@/components/brand';
import { SignOutButton } from '@/components/sign-out-button';
import { requireMe } from '@/lib/session';

/** Pages a signed-in user passes through before they have a workspace (or to choose one). */
export default async function OnboardingLayout({ children }: { children: ReactNode }) {
  const me = await requireMe();
  return (
    <div className="min-h-screen">
      <header className="border-b bg-card">
        <div className="mx-auto flex h-12 max-w-3xl items-center justify-between px-4">
          <Brand />
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <span data-testid="signed-in-as">{me.user.email}</span>
            <SignOutButton />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-8">{children}</main>
    </div>
  );
}
