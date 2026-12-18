'use client';

import type { Schemas } from '@dpdp/shared-types';
import { Alert, Button, Select, Textarea } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { describeError, send } from '@/lib/client-api';

const CATEGORIES: { value: Schemas['SuspensionCategory']; label: string }[] = [
  { value: 'BILLING', label: 'Billing' },
  { value: 'SECURITY', label: 'Security' },
  { value: 'COMPLIANCE', label: 'Compliance' },
  { value: 'CUSTOMER_REQUEST', label: 'Customer request' },
  { value: 'OTHER', label: 'Other' },
];

export function LifecycleActions({
  tenantId,
  status,
}: {
  tenantId: string;
  status: Schemas['TenantStatus'];
}) {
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
      setError(describeError(result, 'We could not suspend the tenant.'));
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
      setError(describeError(result, 'We could not reactivate the tenant.'));
      return;
    }
    router.refresh();
  }

  if (status === 'SUSPENDED') {
    return (
      <div className="grid gap-2">
        {error ? <Alert variant="destructive">{error}</Alert> : null}
        <Button onClick={reactivate} disabled={busy} data-testid="reactivate">
          Reactivate workspace
        </Button>
        <p className="text-xs text-muted-foreground">
          The status it had before the suspension is restored.
        </p>
      </div>
    );
  }
  if (status === 'CLOSED' || status === 'OFFBOARDING') {
    return (
      <p className="text-xs text-muted-foreground">
        A {status} workspace cannot be suspended here.
      </p>
    );
  }
  return (
    <form onSubmit={suspend} className="grid gap-3" data-testid="suspend-form">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <Field
        id="reason-category"
        label="Category"
        hint="The only part of the reason the workspace's admins are told."
      >
        <Select
          id="reason-category"
          name="reason_category"
          defaultValue="OTHER"
          aria-describedby="reason-category-hint"
        >
          {CATEGORIES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </Select>
      </Field>
      <Field id="reason" label="Reason (staff only)" hint="5 to 500 characters. No personal data.">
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
        Suspend workspace
      </Button>
    </form>
  );
}
