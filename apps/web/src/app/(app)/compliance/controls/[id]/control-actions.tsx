'use client';

import type { Schemas } from '@dpdp/shared-types';
import { Alert, Button, Input, Select, Textarea } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';

interface Option {
  value: string;
  label: string;
}

/** `datetime-local` wants "YYYY-MM-DDTHH:mm"; the API stores an instant. We use UTC both ways. */
const toInput = (iso: string | null) => (iso ? iso.slice(0, 16) : '');
const fromInput = (value: string) => (value ? new Date(`${value}:00Z`).toISOString() : null);

export function ControlActions(props: {
  controlId: string;
  status: Schemas['ControlStatus'];
  applicability: Schemas['ControlApplicability'];
  allowed: Option[];
  ownerUserId: string | null;
  dueAt: string | null;
  gapDescription: string | null;
  members: Option[];
  mayUpdate: boolean;
  mayApprove: boolean;
  mayAssign: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const url = `/api/v1/controls/${props.controlId}`;

  async function run(
    method: 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    body: unknown,
    done: string,
    onOk?: () => void,
  ) {
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await send(method, path, body);
    setBusy(false);
    if (!result.ok) {
      setError(describeError(t, result, t('controlActions.failed')));
      return;
    }
    setNotice(done);
    onOk?.();
    router.refresh();
  }

  function onStatus(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    void run(
      'PATCH',
      url,
      { status: String(form.get('status')), reason: String(form.get('reason')).trim() },
      t('controlActions.statusUpdated'),
      () => formElement.reset(),
    );
  }

  function onDetails(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const owner = String(form.get('owner') ?? '');
    void run(
      'PATCH',
      url,
      {
        ...(props.mayAssign ? { owner_user_id: owner || null } : {}),
        due_at: fromInput(String(form.get('due') ?? '')),
        gap_description: String(form.get('gap') ?? '').trim() || null,
      },
      t('controlActions.detailsSaved'),
    );
  }

  function onApproveNa(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void run(
      'PUT',
      `${url}/not-applicable`,
      { rationale: String(form.get('rationale')).trim() },
      t('controlActions.markedNa'),
    );
  }

  const canChangeStatus =
    props.mayUpdate &&
    props.allowed.length > 0 &&
    props.applicability !== 'NOT_APPLICABLE_APPROVED';

  return (
    <div className="grid gap-6" data-testid="control-actions">
      {error ? (
        <Alert variant="destructive" data-testid="control-error">
          {error}
        </Alert>
      ) : null}
      {notice ? <Alert variant="success">{notice}</Alert> : null}

      {canChangeStatus ? (
        <form onSubmit={onStatus} className="grid gap-3 sm:max-w-lg" data-testid="status-form">
          <h3 className="font-medium">{t('controlActions.changeStatus')}</h3>
          <Field id="new-status" label={t('controlActions.newStatus')}>
            <Select id="new-status" name="status">
              {props.allowed.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            id="status-reason"
            label={t('controlActions.reason')}
            hint={t('controlActions.reasonHint')}
          >
            <Textarea id="status-reason" name="reason" required maxLength={1000} />
          </Field>
          <div>
            <Button type="submit" disabled={busy}>
              {t('controlActions.updateStatus')}
            </Button>
          </div>
        </form>
      ) : props.applicability === 'NOT_APPLICABLE_APPROVED' ? (
        <p className="text-sm text-muted-foreground">{t('controlActions.naNotTracked')}</p>
      ) : null}

      {props.mayUpdate ? (
        <form onSubmit={onDetails} className="grid gap-3 sm:max-w-lg" data-testid="details-form">
          <h3 className="font-medium">{t('controlActions.detailsTitle')}</h3>
          {props.mayAssign ? (
            <Field id="owner" label={t('controls.col.owner')}>
              <Select id="owner" name="owner" defaultValue={props.ownerUserId ?? ''}>
                <option value="">{t('common.unassigned')}</option>
                {props.members.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          <Field id="due" label={t('controlActions.dueUtc')}>
            <Input id="due" name="due" type="datetime-local" defaultValue={toInput(props.dueAt)} />
          </Field>
          <Field id="gap" label={t('controlActions.gapDescription')}>
            <Textarea
              id="gap"
              name="gap"
              maxLength={2000}
              defaultValue={props.gapDescription ?? ''}
            />
          </Field>
          <div>
            <Button type="submit" variant="outline" disabled={busy}>
              {t('controlActions.saveDetails')}
            </Button>
          </div>
        </form>
      ) : null}

      {props.mayApprove && props.applicability === 'NOT_APPLICABLE_PROPOSED' ? (
        <form onSubmit={onApproveNa} className="grid gap-3 sm:max-w-lg" data-testid="na-form">
          <h3 className="font-medium">{t('controlActions.approveNaTitle')}</h3>
          <p className="text-sm text-muted-foreground">{t('controlActions.approveNaHint')}</p>
          <Field id="rationale" label={t('controlActions.rationale')}>
            <Textarea id="rationale" name="rationale" required maxLength={2000} />
          </Field>
          <div>
            <Button type="submit" variant="outline" disabled={busy}>
              {t('controlActions.approveNa')}
            </Button>
          </div>
        </form>
      ) : null}

      {props.mayApprove && props.applicability === 'NOT_APPLICABLE_APPROVED' ? (
        <div>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() =>
              void run(
                'DELETE',
                `${url}/not-applicable`,
                undefined,
                t('controlActions.approvalWithdrawn'),
              )
            }
          >
            {t('controlActions.withdrawNa')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
