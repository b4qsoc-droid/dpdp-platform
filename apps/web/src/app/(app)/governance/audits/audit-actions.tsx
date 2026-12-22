'use client';

import { Alert, Button } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useT } from '@/i18n/client';
import { send } from '@/lib/client-api';
import { governanceError } from '@/lib/governance-client';

/** Status moves of one audit. Closing is final, so it asks first; the API checks the move and the permission. */
export function AuditActions({
  id,
  moves,
}: {
  id: string;
  moves: { to: string; labelKey: string }[];
}) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (moves.length === 0) return null;

  async function move(to: string) {
    if (to === 'CLOSED' && !window.confirm(t('governance.audits.closeConfirm'))) return;
    setBusy(true);
    setError(null);
    const result = await send('POST', `/api/v1/audits/${id}/transitions`, { to_status: to });
    setBusy(false);
    if (!result.ok) setError(governanceError(t, result, t('governance.audits.stepNotSaved')));
    router.refresh();
  }

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap gap-2">
        {moves.map((m) => (
          <Button
            key={m.to}
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => move(m.to)}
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
