'use client';

import { Alert, Button, Input, Select, Textarea } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { send } from '@/lib/client-api';
import { dateToIso, governanceError } from '@/lib/governance-client';

/**
 * Approve or reject one item. When the visitor may not decide (their own upload, or a role without
 * the approve permission) the controls stay visible but disabled, with the reason written out: the
 * API refuses the same requests (403 separation_of_duties) even if this screen were bypassed.
 */
export function ReviewForm({
  evidenceId,
  blockedReason,
  approvalBlockedReason,
}: {
  evidenceId: string;
  blockedReason: string | null;
  approvalBlockedReason: string | null;
}) {
  const t = useT();
  const router = useRouter();
  const [decision, setDecision] = useState<'APPROVED' | 'REJECTED'>(
    approvalBlockedReason ? 'REJECTED' : 'APPROVED',
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const disabled = blockedReason !== null || busy;
  const id = (name: string) => `${name}-${evidenceId}`;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const validUntil = String(form.get('valid_until') ?? '');
    setBusy(true);
    setError(null);
    const result = await send('POST', `/api/v1/evidence/${evidenceId}/review`, {
      decision,
      rationale: String(form.get('rationale') ?? '').trim(),
      ...(decision === 'APPROVED' && validUntil ? { valid_until: dateToIso(validUntil) } : {}),
    });
    setBusy(false);
    if (!result.ok) {
      setError(governanceError(t, result, t('governance.review.notSaved')));
      router.refresh();
      return;
    }
    router.refresh();
  }

  return (
    <form
      onSubmit={onSubmit}
      className="grid gap-3 border-t pt-3"
      aria-label={t('governance.review.formAria')}
    >
      {blockedReason ? (
        <Alert variant="warning" data-testid="review-blocked">
          {blockedReason}
        </Alert>
      ) : null}
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <div className="grid gap-3 sm:grid-cols-[12rem_1fr_12rem]">
        <Field id={id('decision')} label={t('governance.review.decision')}>
          <Select
            id={id('decision')}
            value={decision}
            disabled={disabled}
            onChange={(e) => setDecision(e.target.value as typeof decision)}
          >
            <option value="APPROVED" disabled={approvalBlockedReason !== null}>
              {t('governance.review.approve')}
            </option>
            <option value="REJECTED">{t('governance.review.reject')}</option>
          </Select>
        </Field>
        <Field id={id('rationale')} label={t('governance.review.rationale')}>
          <Textarea
            id={id('rationale')}
            name="rationale"
            required
            maxLength={1000}
            disabled={disabled}
            className="min-h-9"
          />
        </Field>
        {decision === 'APPROVED' ? (
          <Field id={id('valid')} label={t('governance.review.validUntil')}>
            <Input id={id('valid')} name="valid_until" type="date" disabled={disabled} />
          </Field>
        ) : null}
      </div>
      {approvalBlockedReason && !blockedReason ? (
        <p className="text-xs text-muted-foreground" data-testid="approval-blocked">
          {approvalBlockedReason}
        </p>
      ) : null}
      <div>
        <Button type="submit" disabled={disabled}>
          {busy
            ? t('governance.asset.saving')
            : decision === 'APPROVED'
              ? t('governance.review.approve')
              : t('governance.review.reject')}
        </Button>
      </div>
    </form>
  );
}
