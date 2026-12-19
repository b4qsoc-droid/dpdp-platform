'use client';

import { Alert, Button, Input } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { send } from '@/lib/client-api';
import { governanceError, newIdempotencyKey } from '@/lib/governance-client';
import { IMPORT_CODE_LABEL_KEY, labelOf } from '@/lib/governance-labels';

interface RowError {
  row: number;
  column: string | null;
  code: string;
}

/**
 * CSV import, all or nothing: the server validates every row first and stores nothing when any row
 * fails. The list below is that refusal, row by row (row numbers, column names and codes only; cell
 * values are never echoed back).
 */
export function ImportPanel({ columns }: { columns: readonly string[] }) {
  const t = useT();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<RowError[] | null>(null);
  const [imported, setImported] = useState<number | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const file = new FormData(formElement).get('file');
    setError(null);
    setRowErrors(null);
    setImported(null);
    if (!(file instanceof File) || file.size === 0) {
      setError(t('governance.import.chooseFile'));
      return;
    }
    setBusy(true);
    const csv = await file.text();
    const result = await send<{ imported: number }>(
      'POST',
      '/api/v1/data-assets/import',
      { csv },
      { 'Idempotency-Key': newIdempotencyKey() },
    );
    setBusy(false);
    if (!result.ok || !result.data) {
      const details = result.details as { errors?: RowError[] } | null;
      if (result.status === 422 && details?.errors) {
        setRowErrors(details.errors);
        return;
      }
      setError(governanceError(t, result, t('governance.import.failed')));
      return;
    }
    setImported(result.data.imported);
    formElement.reset();
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-4" data-testid="import-form">
      <p className="text-sm text-muted-foreground">
        {t.rich(
          'governance.import.intro',
          { strong: (chunks) => <strong>{chunks}</strong> },
          { optional: columns.filter((c) => c !== 'name' && c !== 'asset_type').join(', ') },
        )}
      </p>
      <Field id="import-file" label={t('governance.import.file')}>
        <Input id="import-file" name="file" type="file" accept=".csv,text/csv" />
      </Field>
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      {imported !== null ? (
        <Alert variant="success" data-testid="import-done">
          {t.plural('governance.import.done', imported)}
        </Alert>
      ) : null}
      {rowErrors ? (
        <Alert variant="destructive" data-testid="import-refused">
          <p className="font-medium">{t.plural('governance.import.refused', rowErrors.length)}</p>
          <table className="mt-2 w-full text-left text-sm">
            <thead>
              <tr>
                <th scope="col" className="pr-4 font-medium">
                  {t('governance.import.row')}
                </th>
                <th scope="col" className="pr-4 font-medium">
                  {t('governance.import.column')}
                </th>
                <th scope="col" className="font-medium">
                  {t('governance.import.problem')}
                </th>
              </tr>
            </thead>
            <tbody data-testid="import-errors">
              {rowErrors.map((e, i) => (
                <tr key={i}>
                  <td className="pr-4">{e.row === 0 ? t('governance.import.wholeFile') : e.row}</td>
                  <td className="pr-4">{e.column ?? '–'}</td>
                  <td>{labelOf(t, IMPORT_CODE_LABEL_KEY, e.code)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs">{t('governance.import.headerNote')}</p>
        </Alert>
      ) : null}
      <div>
        <Button type="submit" disabled={busy}>
          {busy ? t('governance.import.importing') : t('governance.import.submit')}
        </Button>
      </div>
    </form>
  );
}
