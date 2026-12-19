'use client';

import { Alert, Button } from '@dpdp/ui';
import { useState } from 'react';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';

export function ResendVerification({ email }: { email: string }) {
  const t = useT();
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
        ? { kind: 'sent', text: t('verifyEmail.resent') }
        : { kind: 'error', text: describeError(t, result, t('verifyEmail.resendFailed')) },
    );
  }

  return (
    <div className="grid gap-2">
      {state.kind !== 'idle' ? (
        <Alert variant={state.kind === 'sent' ? 'success' : 'destructive'}>{state.text}</Alert>
      ) : null}
      <Button variant="outline" onClick={resend} disabled={busy}>
        {busy ? t('verifyEmail.sending') : t('verifyEmail.resend')}
      </Button>
    </div>
  );
}
