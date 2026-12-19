'use client';

import { Button } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useT } from '@/i18n/client';
import { send } from '@/lib/client-api';

export function SignOutButton() {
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
    <Button variant="ghost" size="sm" onClick={signOut} disabled={busy}>
      {t('common.signOut')}
    </Button>
  );
}
