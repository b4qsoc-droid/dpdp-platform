'use client';

import { Alert, Button } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { describeError, send } from '@/lib/client-api';

export function SnapshotButton() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="grid gap-2">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <div>
        <Button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            const result = await send('POST', '/api/v1/readiness/snapshot');
            setBusy(false);
            if (!result.ok) setError(describeError(result, 'We could not store the snapshot.'));
            else router.refresh();
          }}
        >
          {busy ? 'Storing…' : 'Store a snapshot'}
        </Button>
      </div>
    </div>
  );
}
