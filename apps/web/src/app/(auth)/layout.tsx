import { Card, CardContent } from '@dpdp/ui';
import Image from 'next/image';
import type { ReactNode } from 'react';
import { Brand } from '@/components/brand';
import { ThemeToggle } from '@/components/theme-toggle';
import { getT } from '@/i18n/server';

/**
 * Sign-in, sign-up, email verification and invitations. From `lg` the left half is the product's one
 * gradient hero band (logo, name and description); below that the logo and name sit above the form.
 */
export default async function AuthLayout({ children }: { children: ReactNode }) {
  const t = await getT();
  return (
    <div className="grid min-h-screen lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <aside className="bg-brand-gradient relative hidden overflow-hidden lg:block">
        {/* Soft light shapes; decorative. */}
        <div
          aria-hidden="true"
          className="absolute -top-24 -right-24 size-96 rounded-full bg-brand-pink/25 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="absolute -bottom-32 -left-16 size-[28rem] rounded-full bg-brand-highlight/20 blur-3xl"
        />
        <div className="relative flex h-full flex-col justify-between p-12 xl:p-16">
          <div className="flex items-center gap-4">
            <span className="inline-flex rounded-2xl bg-white p-1.5 shadow-lg">
              <Image
                src="/brand/dpdp-logo.png"
                alt=""
                width={64}
                height={64}
                unoptimized
                priority
              />
            </span>
            <span className="font-heading text-3xl font-bold tracking-tight text-white">
              {t('app.name')}
            </span>
          </div>
          <p className="max-w-md font-heading text-2xl leading-snug font-semibold text-white">
            {t('app.description')}
          </p>
          <div aria-hidden="true" />
        </div>
      </aside>
      <main className="flex flex-col items-center justify-center px-4 py-10 sm:px-8">
        <div className="grid w-full max-w-md gap-6">
          <div className="flex items-center justify-between gap-4">
            <Brand size="lg" className="lg:invisible" />
            <ThemeToggle />
          </div>
          <Card className="shadow-lg">
            <CardContent className="p-6 sm:p-8">{children}</CardContent>
          </Card>
          <p className="text-xs text-muted-foreground">{t('auth.workInProgress')}</p>
        </div>
      </main>
    </div>
  );
}
