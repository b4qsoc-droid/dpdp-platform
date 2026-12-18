'use client';

import { Alert, Button } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { describeError, send } from '@/lib/client-api';

export function SelectWorkspaceButton({ tenantId }: { tenantId: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  async function select() {
    const result = await send('PUT', '/api/v1/session/tenant', { tenant_id: tenantId });
    if (!result.ok) {
      setError(describeError(result, 'We could not open this workspace.'));
      return;
    }
    router.push('/workspace');
    router.refresh();
  }
  return (
    <div className="grid gap-2">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <Button size="sm" onClick={select}>
        Open
      </Button>
    </div>
  );
}
