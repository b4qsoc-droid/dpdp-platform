'use client';

import { Alert, Button, Input } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { send } from '@/lib/client-api';
import { governanceError, newIdempotencyKey } from '@/lib/governance-client';
import { IMPORT_CODE_LABEL } from '@/lib/governance-labels';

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
      setError('Choose a CSV file first.');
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
      setError(governanceError(result, 'The file was not imported.'));
      return;
    }
    setImported(result.data.imported);
    formElement.reset();
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-4" data-testid="import-form">
      <p className="text-sm text-muted-foreground">
        A CSV file with a header row. Required columns: <strong>name</strong> and{' '}
        <strong>asset_type</strong>. Optional:{' '}
        {columns.filter((c) => c !== 'name' && c !== 'asset_type').join(', ')}. Up to 1000 rows and
        1 MB. If any row fails, nothing is imported.
      </p>
      <Field id="import-file" label="CSV file">
        <Input id="import-file" name="file" type="file" accept=".csv,text/csv" />
      </Field>
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      {imported !== null ? (
        <Alert variant="success" data-testid="import-done">
          {imported} asset{imported === 1 ? '' : 's'} imported.
        </Alert>
      ) : null}
      {rowErrors ? (
        <Alert variant="destructive" data-testid="import-refused">
          <p className="font-medium">
            The file was refused and nothing was imported. {rowErrors.length} problem
            {rowErrors.length === 1 ? '' : 's'} to fix:
          </p>
          <table className="mt-2 w-full text-left text-sm">
            <thead>
              <tr>
                <th scope="col" className="pr-4 font-medium">
                  Row
                </th>
                <th scope="col" className="pr-4 font-medium">
                  Column
                </th>
                <th scope="col" className="font-medium">
                  Problem
                </th>
              </tr>
            </thead>
            <tbody data-testid="import-errors">
              {rowErrors.map((e, i) => (
                <tr key={i}>
                  <td className="pr-4">{e.row === 0 ? 'Whole file' : e.row}</td>
                  <td className="pr-4">{e.column ?? '–'}</td>
                  <td>{IMPORT_CODE_LABEL[e.code] ?? e.code}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs">Row 1 is the header, so the first asset is row 2.</p>
        </Alert>
      ) : null}
      <div>
        <Button type="submit" disabled={busy}>
          {busy ? 'Importing…' : 'Import file'}
        </Button>
      </div>
    </form>
  );
}
