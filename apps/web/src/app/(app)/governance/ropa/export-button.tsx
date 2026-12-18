'use client';

import { Alert, Button } from '@dpdp/ui';
import { useState } from 'react';
import { send } from '@/lib/client-api';
import { governanceError } from '@/lib/governance-client';

/** Downloads the whole register as CSV. A register that is too large is refused, never cut off. */
export function ExportButton() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  return (
    <div className="grid gap-2">
      <Button
        type="button"
        variant="outline"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          setDone(null);
          const result = await send<{
            file_name: string;
            content_type: string;
            csv: string;
            row_count: number;
          }>('GET', '/api/v1/ropa/export');
          setBusy(false);
          if (!result.ok || !result.data) {
            setError(
              result.status === 422
                ? `The register is too large to export in one file. ${result.message ?? ''}`.trim()
                : governanceError(result, 'The export failed.'),
            );
            return;
          }
          const url = URL.createObjectURL(
            new Blob([result.data.csv], { type: result.data.content_type }),
          );
          const link = document.createElement('a');
          link.href = url;
          link.download = result.data.file_name;
          link.click();
          URL.revokeObjectURL(url);
          setDone(
            `${result.data.row_count} record${result.data.row_count === 1 ? '' : 's'} exported.`,
          );
        }}
      >
        {busy ? 'Exporting…' : 'Export CSV'}
      </Button>
      {error ? (
        <Alert variant="destructive" data-testid="export-error">
          {error}
        </Alert>
      ) : null}
      {done ? (
        <Alert variant="success" data-testid="export-done">
          {done}
        </Alert>
      ) : null}
    </div>
  );
}
