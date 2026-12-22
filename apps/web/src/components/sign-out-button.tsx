'use client';

import { Button, LogOut, cn } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useT } from '@/i18n/client';
import { send } from '@/lib/client-api';

export function SignOutButton({ className }: { className?: string }) {
  const t = useT();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function signOut() {
    setBusy(true);
    await send('POST', '/api/auth/sign-out', {});
    router.push('/sign-in');
    router.refresh();
  }
  return (
    <Button variant="ghost" size="sm" onClick={signOut} disabled={busy} className={cn(className)}>
      <LogOut className="size-4" aria-hidden="true" />
      {t('common.signOut')}
    </Button>
  );
}
