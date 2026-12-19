'use client';

import { Alert, Button, Checkbox, Label } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';

export function GrantActions({ id, status }: { id: string; status: string }) {
  const t = useT();
  const router = useRouter();
  const [allowWrite, setAllowWrite] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function act(action: 'approve' | 'deny' | 'revoke') {
    setBusy(true);
    setError(null);
    const result = await send(
      'POST',
      `/api/v1/tenant/support-access/${id}/${action}`,
      action === 'approve' ? { allow_write: allowWrite } : {},
    );
    setBusy(false);
    if (!result.ok) {
      setError(
        result.code === 'request_lapsed'
          ? t('support.lapsed')
          : describeError(t, result, t('support.decisionFailed')),
      );
      return;
    }
    router.refresh();
  }

  if (status !== 'REQUESTED' && status !== 'APPROVED') return null;
  return (
    <div className="grid gap-2">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      {status === 'REQUESTED' ? (
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <Checkbox
              id={`write-${id}`}
              checked={allowWrite}
              onChange={(e) => setAllowWrite(e.target.checked)}
            />
            <Label htmlFor={`write-${id}`} className="font-normal">
              {t('support.allowWrite')}
            </Label>
          </div>
          <Button size="sm" onClick={() => act('approve')} disabled={busy}>
            {t('support.approve')}
          </Button>
          <Button size="sm" variant="outline" onClick={() => act('deny')} disabled={busy}>
            {t('support.deny')}
          </Button>
        </div>
      ) : (
        <Button size="sm" variant="destructive" onClick={() => act('revoke')} disabled={busy}>
          {t('support.revokeNow')}
        </Button>
      )}
    </div>
  );
}
