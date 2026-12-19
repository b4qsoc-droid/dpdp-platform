'use client';

import { Alert, Button } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';

export function AcceptInvitation({ token }: { token: string }) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function accept() {
    setBusy(true);
    setError(null);
    const result = await send<{ tenant_id: string }>('POST', '/api/v1/invitations/accept', {
      token,
    });
    if (!result.ok || !result.data) {
      setBusy(false);
      setError(
        result.status === 404
          ? t('acceptInvitation.wrongAccount')
          : result.status === 409
            ? t('acceptInvitation.expired')
            : describeError(t, result, t('acceptInvitation.failed')),
      );
      return;
    }
    const selected = await send('PUT', '/api/v1/session/tenant', {
      tenant_id: result.data.tenant_id,
    });
    setBusy(false);
    if (!selected.ok) {
      setError(describeError(t, selected, t('acceptInvitation.joinedNotOpened')));
      router.push('/workspaces');
      return;
    }
    router.push('/');
    router.refresh();
  }

  return (
    <div className="grid gap-3">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <Button onClick={accept} disabled={busy}>
        {busy ? t('acceptInvitation.joining') : t('acceptInvitation.accept')}
      </Button>
    </div>
  );
}
