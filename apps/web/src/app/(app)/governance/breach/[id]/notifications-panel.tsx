'use client';

import type { Schemas } from '@dpdp/shared-types';
import { Alert, Badge, Button, Input, Select, Textarea } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { send } from '@/lib/client-api';
import { governanceError, utcDateTimeToIso } from '@/lib/governance-client';
import {
  AUDIENCE_LABEL_KEY,
  NOTIFICATION_KIND_LABEL_KEY,
  NOTIFICATION_STATUS_LABEL_KEY,
  labelOf,
} from '@/lib/governance-labels';
import { formatDateTime } from '@/lib/format';

type Notification = Schemas['IncidentNotification'];

/**
 * Notices and reports for this incident. A draft is not a submission: a notice counts as sent only with a
 * send time and delivery proof (an acknowledgement or reference number). The platform records what you did;
 * it does not send anything to the Board or to anyone else.
 */
export function NotificationsPanel({
  incidentId,
  notifications,
  mayWrite,
  mayApprove,
  closed,
}: {
  incidentId: string;
  notifications: Notification[];
  mayWrite: boolean;
  mayApprove: boolean;
  closed: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(path: string, body: unknown, fail: string) {
    setBusy(true);
    setError(null);
    const result = await send('POST', path, body);
    setBusy(false);
    if (!result.ok) {
      setError(governanceError(t, result, fail));
      router.refresh();
      return false;
    }
    router.refresh();
    return true;
  }

  async function onAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    const draft = String(form.get('draft') ?? '').trim();
    const recipients = String(form.get('recipients') ?? '').trim();
    const ok = await run(
      `/api/v1/incidents/${incidentId}/notifications`,
      {
        audience: String(form.get('audience')),
        kind: String(form.get('kind')),
        ...(recipients ? { recipient_description: recipients } : {}),
        ...(draft ? { content_draft: draft } : {}),
      },
      t('governance.breach.notices.draftNotSaved'),
    );
    if (ok) formEl.reset();
  }

  async function onSend(event: FormEvent<HTMLFormElement>, id: string) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    await run(
      `/api/v1/incidents/${incidentId}/notifications/${id}/transitions`,
      {
        to_status: 'SENT',
        sent_at: utcDateTimeToIso(String(form.get('sent_at'))),
        delivery_reference: String(form.get('reference') ?? '').trim(),
      },
      t('governance.breach.notices.notSent'),
    );
  }

  return (
    <div className="grid gap-4">
      {error ? (
        <Alert variant="destructive" data-testid="notification-error">
          {error}
        </Alert>
      ) : null}
      {notifications.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('governance.breach.notices.empty')}</p>
      ) : (
        <ul className="grid gap-3" data-testid="notifications">
          {notifications.map((n) => (
            <li
              key={n.id}
              className="grid gap-2 rounded-md border p-3"
              data-testid={`notice-${n.id}`}
            >
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-medium">
                  {t('governance.breach.notices.noticeTo', {
                    kind: labelOf(t, NOTIFICATION_KIND_LABEL_KEY, n.kind),
                    audience: labelOf(t, AUDIENCE_LABEL_KEY, n.audience),
                  })}
                </span>
                <Badge variant={n.status === 'SENT' ? 'success' : 'secondary'}>
                  {labelOf(t, NOTIFICATION_STATUS_LABEL_KEY, n.status)}
                </Badge>
              </div>
              {n.recipient_description ? (
                <p className="text-sm text-muted-foreground">{n.recipient_description}</p>
              ) : null}
              {n.status === 'SENT' ? (
                <p className="text-sm">
                  {t('governance.breach.notices.sent', {
                    at: formatDateTime(n.sent_at),
                    proof: n.delivery_reference ?? t('governance.breach.notices.evidenceItem'),
                  })}
                </p>
              ) : null}
              {mayWrite &&
              !closed &&
              (n.status === 'DRAFT' || n.status === 'FAILED') &&
              mayApprove ? (
                <div>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      run(
                        `/api/v1/incidents/${incidentId}/notifications/${n.id}/transitions`,
                        { to_status: 'APPROVED' },
                        t('governance.breach.notices.notApproved'),
                      )
                    }
                  >
                    {t('governance.breach.notices.approve')}
                  </Button>
                </div>
              ) : null}
              {mayWrite && !closed && n.status === 'APPROVED' ? (
                <form
                  onSubmit={(e) => onSend(e, n.id)}
                  className="grid gap-2 border-t pt-2 sm:grid-cols-[14rem_1fr_auto] sm:items-end"
                  aria-label={t('governance.breach.notices.markSent')}
                >
                  <Field id={`sent-${n.id}`} label={t('governance.breach.notices.sentAt')}>
                    <Input id={`sent-${n.id}`} name="sent_at" type="datetime-local" required />
                  </Field>
                  <Field id={`ref-${n.id}`} label={t('governance.breach.notices.proof')}>
                    <Input id={`ref-${n.id}`} name="reference" required maxLength={200} />
                  </Field>
                  <Button type="submit" disabled={busy}>
                    {t('governance.breach.notices.markSent')}
                  </Button>
                </form>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {mayWrite && !closed ? (
        <form
          onSubmit={onAdd}
          className="grid gap-3 border-t pt-3"
          aria-label={t('governance.breach.notices.addDraftLabel')}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="n-audience" label={t('governance.breach.notices.audience')}>
              <Select id="n-audience" name="audience" defaultValue="DATA_PROTECTION_BOARD">
                {Object.entries(AUDIENCE_LABEL_KEY).map(([v, key]) => (
                  <option key={v} value={v}>
                    {t(key)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field id="n-kind" label={t('governance.breach.notices.kind')}>
              <Select id="n-kind" name="kind" defaultValue="INTIMATION">
                {Object.entries(NOTIFICATION_KIND_LABEL_KEY).map(([v, key]) => (
                  <option key={v} value={v}>
                    {t(key)}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Field
            id="n-recipients"
            label={t('governance.breach.notices.recipients')}
            hint={t('governance.breach.notices.recipientsHint')}
          >
            <Input id="n-recipients" name="recipients" maxLength={500} />
          </Field>
          <Field id="n-draft" label={t('governance.breach.notices.draft')}>
            <Textarea id="n-draft" name="draft" maxLength={5000} />
          </Field>
          <div>
            <Button type="submit" variant="outline" disabled={busy}>
              {t('governance.breach.notices.addDraft')}
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
