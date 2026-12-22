import type { ReactNode } from 'react';
import { Brand } from '@/components/brand';
import { SignOutButton } from '@/components/sign-out-button';
import { ThemeToggle } from '@/components/theme-toggle';
import { requireMe } from '@/lib/session';

/** Pages a signed-in user passes through before they have a workspace (or to choose one). */
export default async function OnboardingLayout({ children }: { children: ReactNode }) {
  const me = await requireMe();
  return (
    <div className="min-h-screen">
      <header className="border-b bg-card">
        <div className="mx-auto flex h-16 max-w-3xl items-center justify-between gap-3 px-4 sm:px-6">
          <Brand />
          <div className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
            <span className="hidden truncate sm:inline" data-testid="signed-in-as">
              {me.user.email}
            </span>
            <ThemeToggle />
            <SignOutButton />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-8 sm:px-6 sm:py-10">{children}</main>
    </div>
  );
}
