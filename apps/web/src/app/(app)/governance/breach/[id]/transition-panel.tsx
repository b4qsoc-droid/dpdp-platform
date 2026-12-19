'use client';

import { Alert, Button, Textarea } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { send } from '@/lib/client-api';
import { governanceError } from '@/lib/governance-client';

/** The next steps the state machine allows. The API checks the move and the permission again. */
export function TransitionPanel({
  incidentId,
  moves,
}: {
  incidentId: string;
  moves: { to: string; labelKey: string; needsReason?: boolean }[];
}) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');
  if (moves.length === 0)
    return (
      <p className="text-sm text-muted-foreground">{t('governance.breach.transition.none')}</p>
    );

  async function move(to: string, needsReason: boolean | undefined) {
    setBusy(true);
    setError(null);
    const result = await send('POST', `/api/v1/incidents/${incidentId}/transitions`, {
      to_status: to,
      ...(needsReason ? { reason: reason.trim() } : {}),
    });
    setBusy(false);
    if (!result.ok) {
      setError(governanceError(t, result, t('governance.breach.transition.notSaved')));
      router.refresh();
      return;
    }
    router.refresh();
  }

  return (
    <div className="grid gap-3">
      {error ? (
        <Alert variant="destructive" data-testid="transition-error">
          {error}
        </Alert>
      ) : null}
      {moves.some((m) => m.needsReason) ? (
        <Field
          id={`reason-${incidentId}`}
          label={t('governance.breach.transition.reason')}
          hint={t('governance.breach.transition.reasonHint')}
        >
          <Textarea
            id={`reason-${incidentId}`}
            value={reason}
            maxLength={1000}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {moves.map((m) => (
          <Button
            key={m.to}
            type="button"
            disabled={busy}
            onClick={() => move(m.to, m.needsReason)}
          >
            {t(m.labelKey)}
          </Button>
        ))}
      </div>
    </div>
  );
}
