'use client';

import { Alert, Button } from '@dpdp/ui';
import { useState } from 'react';
import { describeError, send } from '@/lib/client-api';

export function ResendVerification({ email }: { email: string }) {
  const [state, setState] = useState<{ kind: 'idle' | 'sent' | 'error'; text?: string }>({
    kind: 'idle',
  });
  const [busy, setBusy] = useState(false);

  async function resend() {
    setBusy(true);
    const result = await send('POST', '/api/auth/send-verification-email', {
      email,
      callbackURL: '/sign-in?verified=1',
    });
    setBusy(false);
    setState(
      result.ok
        ? {
            kind: 'sent',
            text: 'If that address has an unconfirmed account, a new link is on its way.',
          }
        : { kind: 'error', text: describeError(result, 'We could not send another link.') },
    );
  }

  return (
    <div className="grid gap-2">
      {state.kind !== 'idle' ? (
        <Alert variant={state.kind === 'sent' ? 'success' : 'destructive'}>{state.text}</Alert>
      ) : null}
      <Button variant="outline" onClick={resend} disabled={busy}>
        {busy ? 'Sending…' : 'Send the link again'}
      </Button>
    </div>
  );
}
