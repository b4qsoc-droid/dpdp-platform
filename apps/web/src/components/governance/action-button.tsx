'use client';

import { Alert, Button } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useT } from '@/i18n/client';
import { send } from '@/lib/client-api';
import { governanceError } from '@/lib/governance-client';

/**
 * One button that POSTs (no body, or the given one) and refreshes the page. Every refusal is shown with the
 * API's own sentence (401, 403, 404, 409, 422, 429): the screen never decides who may do what.
 */
export function ActionButton({
  path,
  body,
  label,
  busyLabel,
  failure,
  variant = 'outline',
  confirm,
}: {
  path: string;
  body?: unknown;
  label: string;
  busyLabel?: string;
  failure: string;
  variant?: 'default' | 'outline' | 'destructive';
  /** Asks first (a plain browser confirm) for steps that are hard to take back. */
  confirm?: string;
}) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run() {
    if (confirm && !window.confirm(confirm)) return;
    setBusy(true);
    setError(null);
    const result = await send('POST', path, body);
    setBusy(false);
    if (!result.ok) setError(governanceError(t, result, failure));
    router.refresh();
  }

  return (
    <div className="grid gap-2">
      <div>
        <Button type="button" variant={variant} disabled={busy} onClick={run}>
          {busy ? (busyLabel ?? t('common.saving')) : label}
        </Button>
      </div>
      {error ? (
        <Alert variant="destructive" data-testid="action-error">
          {error}
        </Alert>
      ) : null}
    </div>
  );
}
