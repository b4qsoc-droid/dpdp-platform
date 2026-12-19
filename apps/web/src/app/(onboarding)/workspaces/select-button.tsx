'use client';

import { Alert, Button } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';

export function SelectWorkspaceButton({ tenantId }: { tenantId: string }) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  async function select() {
    const result = await send('PUT', '/api/v1/session/tenant', { tenant_id: tenantId });
    if (!result.ok) {
      setError(describeError(t, result, t('workspaces.openFailed')));
      return;
    }
    router.push('/workspace');
    router.refresh();
  }
  return (
    <div className="grid gap-2">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <Button size="sm" onClick={select}>
        {t('workspaces.open')}
      </Button>
    </div>
  );
}
