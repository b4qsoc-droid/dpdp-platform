'use client';

import { Alert, Button } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';

export function RevokeInvitationButton({ id, email }: { id: string; email: string }) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function revoke() {
    setBusy(true);
    setError(null);
    const result = await send('POST', `/api/v1/tenant/invitations/${id}/revoke`, {});
    setBusy(false);
    if (!result.ok) {
      setError(describeError(t, result, t('team.revokeFailed')));
      return;
    }
    router.refresh();
  }
  return (
    <div className="grid justify-items-end gap-1">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <Button
        size="sm"
        variant="outline"
        onClick={revoke}
        disabled={busy}
        aria-label={t('team.revokeLabel', { email })}
      >
        {t('team.revoke')}
      </Button>
    </div>
  );
}
