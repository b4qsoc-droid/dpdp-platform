'use client';

import type { Schemas } from '@dpdp/shared-types';
import { Alert, Button, Select, Textarea } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';

const CATEGORIES: Schemas['SuspensionCategory'][] = [
  'BILLING',
  'SECURITY',
  'COMPLIANCE',
  'CUSTOMER_REQUEST',
  'OTHER',
];

export function LifecycleActions({
  tenantId,
  status,
}: {
  tenantId: string;
  status: Schemas['TenantStatus'];
}) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function suspend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    const result = await send('POST', `/api/v1/admin/tenants/${tenantId}/suspend`, {
      reason: String(form.get('reason') ?? '').trim(),
      reason_category: String(form.get('reason_category')),
    });
    setBusy(false);
    if (!result.ok) {
      setError(describeError(t, result, t('admin.lifecycle.suspendFailed')));
      return;
    }
    router.refresh();
  }

  async function reactivate() {
    setBusy(true);
    setError(null);
    const result = await send('POST', `/api/v1/admin/tenants/${tenantId}/reactivate`, {});
    setBusy(false);
    if (!result.ok) {
      setError(describeError(t, result, t('admin.lifecycle.reactivateFailed')));
      return;
    }
    router.refresh();
  }

  if (status === 'SUSPENDED') {
    return (
      <div className="grid gap-2">
        {error ? <Alert variant="destructive">{error}</Alert> : null}
        <Button onClick={reactivate} disabled={busy} data-testid="reactivate">
          {t('admin.lifecycle.reactivate')}
        </Button>
        <p className="text-xs text-muted-foreground">{t('admin.lifecycle.restoreHint')}</p>
      </div>
    );
  }
  if (status === 'CLOSED' || status === 'OFFBOARDING') {
    return (
      <p className="text-xs text-muted-foreground">
        {t('admin.lifecycle.cannotSuspend', { status })}
      </p>
    );
  }
  return (
    <form onSubmit={suspend} className="grid gap-3" data-testid="suspend-form">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <Field
        id="reason-category"
        label={t('admin.lifecycle.category')}
        hint={t('admin.lifecycle.categoryHint')}
      >
        <Select
          id="reason-category"
          name="reason_category"
          defaultValue="OTHER"
          aria-describedby="reason-category-hint"
        >
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {t(`admin.lifecycle.categories.${c}`)}
            </option>
          ))}
        </Select>
      </Field>
      <Field id="reason" label={t('admin.lifecycle.reason')} hint={t('admin.lifecycle.reasonHint')}>
        <Textarea
          id="reason"
          name="reason"
          required
          minLength={5}
          maxLength={500}
          aria-describedby="reason-hint"
        />
      </Field>
      <Button type="submit" variant="destructive" disabled={busy}>
        {t('admin.lifecycle.suspend')}
      </Button>
    </form>
  );
}
