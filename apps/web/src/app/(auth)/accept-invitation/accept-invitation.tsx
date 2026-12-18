'use client';

import { Alert, Button } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { describeError, send } from '@/lib/client-api';

export function AcceptInvitation({ token }: { token: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function accept() {
    setBusy(true);
    setError(null);
    const result = await send<{ tenant_id: string }>('POST', '/api/v1/invitations/accept', {
      token,
    });
    if (!result.ok || !result.data) {
      setBusy(false);
      setError(
        result.status === 404
          ? 'This invitation is not valid for the account you are signed in with. Sign in with the invited email address.'
          : result.status === 409
            ? 'This invitation has expired, was revoked, or was already used. Ask your admin for a new one.'
            : describeError(result, 'We could not accept the invitation.'),
      );
      return;
    }
    const selected = await send('PUT', '/api/v1/session/tenant', {
      tenant_id: result.data.tenant_id,
    });
    setBusy(false);
    if (!selected.ok) {
      setError(
        describeError(
          selected,
          'You joined, but we could not open the workspace. Open it from the list.',
        ),
      );
      router.push('/workspaces');
      return;
    }
    router.push('/');
    router.refresh();
  }

  return (
    <div className="grid gap-3">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <Button onClick={accept} disabled={busy}>
        {busy ? 'Joining…' : 'Accept invitation'}
      </Button>
    </div>
  );
}
