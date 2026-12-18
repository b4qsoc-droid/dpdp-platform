'use client';

import type { Schemas } from '@dpdp/shared-types';
import { Alert, Button, Input, Select } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { describeError, send } from '@/lib/client-api';
import { REPORT_LABEL } from './report-labels';

const DAY_MS = 24 * 60 * 60 * 1000;

export function RequestReportForm({ mayAuditTrail }: { mayAuditTrail: boolean }) {
  const router = useRouter();
  const kinds = (Object.keys(REPORT_LABEL) as Array<Schemas['ReportKind']>).filter(
    (k) => k !== 'AUDIT_TRAIL' || mayAuditTrail,
  );
  const [kind, setKind] = useState<Schemas['ReportKind']>(kinds[0]!);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    setNotice(null);
    const body: Record<string, string> = { type: kind };
    if (kind === 'AUDIT_TRAIL') {
      const from = String(form.get('from') ?? '');
      const to = String(form.get('to') ?? '');
      if (!from || !to) {
        setBusy(false);
        setError('Choose the first and the last day to include.');
        return;
      }
      // Dates are days in UTC; the API range is inclusive at the start and exclusive at the end.
      body.from = new Date(`${from}T00:00:00.000Z`).toISOString();
      body.to = new Date(new Date(`${to}T00:00:00.000Z`).getTime() + DAY_MS).toISOString();
    }
    const result = await send('POST', '/api/v1/reports', body);
    setBusy(false);
    if (!result.ok) {
      setError(
        result.code === 'too_many_reports_in_progress'
          ? 'Several reports are still being generated. Wait for one to finish and try again.'
          : result.code === 'date_range_too_long'
            ? 'The date range is too long. Choose at most one year.'
            : result.code === 'invalid_date_range'
              ? 'The last day must not be before the first day, and cannot be in the future.'
              : describeError(result, 'We could not request the report.'),
      );
      return;
    }
    setNotice('Requested. It appears in the history below and is ready in a moment.');
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="grid max-w-md gap-4" data-testid="request-report-form">
      {error ? (
        <Alert variant="destructive" data-testid="request-report-error">
          {error}
        </Alert>
      ) : null}
      {notice ? <Alert data-testid="request-report-notice">{notice}</Alert> : null}
      <Field id="report-type" label="Report">
        <Select
          id="report-type"
          name="type"
          value={kind}
          onChange={(e) => setKind(e.target.value as Schemas['ReportKind'])}
        >
          {kinds.map((k) => (
            <option key={k} value={k}>
              {REPORT_LABEL[k]}
            </option>
          ))}
        </Select>
      </Field>
      {kind === 'AUDIT_TRAIL' ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="report-from" label="From (UTC, inclusive)">
            <Input id="report-from" name="from" type="date" required />
          </Field>
          <Field id="report-to" label="To (UTC, inclusive)" hint="At most one year.">
            <Input id="report-to" name="to" type="date" required />
          </Field>
        </div>
      ) : null}
      <div>
        <Button type="submit" disabled={busy}>
          {busy ? 'Requesting…' : 'Request report'}
        </Button>
      </div>
    </form>
  );
}
