'use client';

import { Alert, Button, Input } from '@dpdp/ui';
import type { Schemas } from '@dpdp/shared-types';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { send } from '@/lib/client-api';

/** Looks a subject up by the client's own reference; the reference is hashed on the server and never stored. */
export function LedgerLookup() {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const ref = String(new FormData(form).get('subject_ref') ?? '').trim();
    if (!ref) return;
    setBusy(true);
    setError(null);
    const res = await send<Schemas['ConsentSubjectLookup']>(
      'POST',
      '/api/v1/consent/subjects/lookup',
      {
        subject_ref: ref,
      },
    );
    setBusy(false);
    if (res.ok && res.data) {
      form.reset();
      router.push(`/consent/ledger?subject=${res.data.subject_id}`);
    } else {
      setError(
        res.status === 404 ? t('consent.ledger.notFound') : t('consent.ledger.lookupFailed'),
      );
    }
  }

  return (
    <form onSubmit={onSubmit} className="grid max-w-xl gap-3" data-testid="ledger-lookup">
      <Field
        id="subject_ref"
        label={t('consent.ledger.reference')}
        hint={t('consent.ledger.referenceHint')}
      >
        <Input id="subject_ref" name="subject_ref" required maxLength={256} autoComplete="off" />
      </Field>
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <div>
        <Button type="submit" disabled={busy}>
          {t('consent.ledger.find')}
        </Button>
      </div>
    </form>
  );
}

/** Re-computes the subject's hash chain on the server and reports the result as-is. */
export function ChainCheck({ subjectId }: { subjectId: string }) {
  const t = useT();
  const [result, setResult] = useState<Schemas['ConsentChainVerification'] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  async function run() {
    setBusy(true);
    setFailed(false);
    const res = await send<Schemas['ConsentChainVerification']>(
      'GET',
      `/api/v1/consent/subjects/${subjectId}/chain`,
    );
    setBusy(false);
    if (res.ok && res.data) setResult(res.data);
    else {
      setResult(null);
      setFailed(true);
    }
  }

  return (
    <div className="grid gap-2" data-testid="chain-check">
      <div>
        <Button variant="outline" onClick={() => void run()} disabled={busy}>
          {t('consent.ledger.verifyChain')}
        </Button>
      </div>
      {failed ? <Alert variant="destructive">{t('consent.ledger.verifyFailed')}</Alert> : null}
      {result ? (
        result.ok ? (
          <Alert variant="success" data-testid="chain-ok">
            {t('consent.ledger.chainOk', { count: String(result.checked) })}
          </Alert>
        ) : (
          <Alert variant="destructive" data-testid="chain-broken">
            {t('consent.ledger.chainBroken', { seq: result.first_bad_seq ?? '?' })}
          </Alert>
        )
      ) : null}
    </div>
  );
}
