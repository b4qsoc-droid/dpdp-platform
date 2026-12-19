import { Card, CardContent } from '@dpdp/ui';
import type { ReactNode } from 'react';
import { Brand } from '@/components/brand';
import { getT } from '@/i18n/server';

export default async function AuthLayout({ children }: { children: ReactNode }) {
  const t = await getT();
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center gap-6 px-4 py-10">
      <Brand />
      <Card>
        <CardContent className="p-6">{children}</CardContent>
      </Card>
      <p className="text-xs text-muted-foreground">{t('auth.workInProgress')}</p>
    </main>
  );
}
