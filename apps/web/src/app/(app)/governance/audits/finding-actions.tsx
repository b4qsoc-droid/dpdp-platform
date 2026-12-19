'use client';

import { Alert, Button } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { send } from '@/lib/client-api';
import { governanceError } from '@/lib/governance-client';

/** Status steps and the retest of one finding. The API checks the step, the owner and the permission. */
export function FindingActions({
  id,
  moves,
  canRetest,
}: {
  id: string;
  moves: { to: string; label: string }[];
  canRetest: boolean;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function post(path: string, body: unknown) {
    setBusy(true);
    setError(null);
    const result = await send('POST', `/api/v1/findings/${id}/${path}`, body);
    setBusy(false);
    if (!result.ok) setError(governanceError(result, 'The step was not saved.'));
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
              Retest passed
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => post('retest', { result: 'FAILED' })}
            >
              Retest failed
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
            {m.label}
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
