'use client';

import { Alert, Button } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { useT } from '@/i18n/client';
import { send } from '@/lib/client-api';
import { governanceError, newIdempotencyKey } from '@/lib/governance-client';

/** Creates one processor task per chosen processor (DATA_PROCESSOR vendors only; the API checks again). */
export function ProcessorForm({
  erasureId,
  vendors,
}: {
  erasureId: string;
  vendors: { id: string; label: string }[];
}) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (vendors.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {t('governance.erasure.processors.noneAvailable')}
      </p>
    );
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const chosen = new FormData(formEl).getAll('vendor').map(String);
    if (chosen.length === 0) return;
    setBusy(true);
    setError(null);
    const result = await send(
      'POST',
      `/api/v1/erasure/${erasureId}/processor-tasks`,
      { vendor_ids: chosen },
      { 'Idempotency-Key': newIdempotencyKey() },
    );
    setBusy(false);
    if (!result.ok) {
      setError(governanceError(t, result, t('governance.erasure.processors.notSaved')));
      return;
    }
    formEl.reset();
    router.refresh();
  }

  return (
    <form
      onSubmit={onSubmit}
      className="grid gap-2"
      aria-label={t('governance.erasure.processors.addLabel')}
    >
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <p className="text-sm text-muted-foreground">{t('governance.erasure.processors.addHelp')}</p>
      {vendors.map((v) => (
        <label key={v.id} className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="vendor" value={v.id} />
          {v.label}
        </label>
      ))}
      <div>
        <Button type="submit" variant="outline" disabled={busy}>
          {busy ? t('common.saving') : t('governance.erasure.processors.submit')}
        </Button>
      </div>
    </form>
  );
}
