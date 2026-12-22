'use client';

import { Alert, Button } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useT } from '@/i18n/client';
import { send } from '@/lib/client-api';
import { governanceError } from '@/lib/governance-client';

/** Status steps and the retest of one finding. The API checks the step, the owner and the permission. */
export function FindingActions({
  id,
  moves,
  canRetest,
}: {
  id: string;
  moves: { to: string; labelKey: string }[];
  canRetest: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function post(path: string, body: unknown) {
    setBusy(true);
    setError(null);
    const result = await send('POST', `/api/v1/findings/${id}/${path}`, body);
    setBusy(false);
    if (!result.ok) setError(governanceError(t, result, t('governance.audits.stepNotSaved')));
    router.refresh();
  }

  if (moves.length === 0) return null;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap gap-2">
        {canRetest ? (
          <>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => post('retest', { result: 'PASSED' })}
            >
              {t('governance.audits.retestPassed')}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => post('retest', { result: 'FAILED' })}
            >
              {t('governance.audits.retestFailed')}
            </Button>
          </>
        ) : null}
        {moves.map((m) => (
          <Button
            key={m.to}
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => post('transitions', { to_status: m.to })}
          >
            {t(m.labelKey)}
          </Button>
        ))}
      </div>
      {error ? (
        <Alert variant="destructive" data-testid="action-error">
          {error}
        </Alert>
      ) : null}
    </div>
  );
}
