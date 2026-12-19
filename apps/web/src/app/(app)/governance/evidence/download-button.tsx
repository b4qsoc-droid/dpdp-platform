'use client';

import { Button } from '@dpdp/ui';
import { useState } from 'react';
import { useT } from '@/i18n/client';
import { send } from '@/lib/client-api';
import { governanceError } from '@/lib/governance-client';

/** Asks for a short-lived signed URL (the server refuses unless the scan is clean) and opens it. */
export function DownloadButton({ evidenceId }: { evidenceId: string }) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="grid gap-1">
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={async () => {
          setError(null);
          const result = await send<{ url: string }>(
            'GET',
            `/api/v1/evidence/${evidenceId}/download`,
          );
          if (!result.ok || !result.data) {
            setError(governanceError(t, result, t('governance.download.failed')));
            return;
          }
          window.open(result.data.url, '_blank', 'noopener,noreferrer');
        }}
      >
        {t('governance.download.button')}
      </Button>
      {error ? <span className="text-xs text-destructive">{error}</span> : null}
    </div>
  );
}
