'use client';

import { Alert, Button, Card, CardContent, Input } from '@dpdp/ui';
import QRCode from 'qrcode';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { describeError, send } from '@/lib/client-api';

interface Enrolment {
  secret: string;
  qr: string;
  backupCodes: string[];
}

export function MfaSetup() {
  const router = useRouter();
  const [enrolment, setEnrolment] = useState<Enrolment | null>(null);
  const [verified, setVerified] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    const result = await send<{ totpURI: string; backupCodes: string[] }>(
      'POST',
      '/api/auth/two-factor/enable',
      { password: String(form.get('password') ?? '') },
    );
    if (!result.ok || !result.data) {
      setBusy(false);
      setError(
        result.status === 400 || result.status === 401
          ? 'The password is not correct.'
          : describeError(result, 'We could not start the setup.'),
      );
      return;
    }
    const secret = new URL(result.data.totpURI).searchParams.get('secret') ?? '';
    // Drawn in the browser: the secret never goes to a third-party QR service.
    const qr = await QRCode.toDataURL(result.data.totpURI, { margin: 1, width: 192 });
    setBusy(false);
    setEnrolment({ secret, qr, backupCodes: result.data.backupCodes });
  }

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    const result = await send('POST', '/api/auth/two-factor/verify-totp', {
      code: String(form.get('code') ?? '').replace(/\s+/g, ''),
    });
    setBusy(false);
    if (!result.ok) {
      setError(
        result.status === 400 || result.status === 401
          ? 'That code is not valid. Enter the current 6-digit code from your app.'
          : describeError(result, 'We could not check the code.'),
      );
      return;
    }
    setVerified(true);
  }

  if (!enrolment) {
    return (
      <form onSubmit={start} className="grid max-w-sm gap-4">
        {error ? <Alert variant="destructive">{error}</Alert> : null}
        <Field
          id="password"
          label="Confirm your password"
          hint="We ask again before changing how you sign in."
        >
          <Input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
          />
        </Field>
        <Button type="submit" disabled={busy}>
          {busy ? 'Starting…' : 'Continue'}
        </Button>
      </form>
    );
  }

  if (verified) {
    return (
      <div className="grid gap-4">
        <Alert variant="success">Your authenticator app is set up. This session is verified.</Alert>
        <Card>
          <CardContent className="grid gap-2 p-4">
            <h2 className="text-sm font-semibold">Backup codes</h2>
            <p className="text-sm text-muted-foreground">
              Each code works once if you lose your phone. They are shown only now: store them
              somewhere safe, not in this browser.
            </p>
            <ul className="grid grid-cols-2 gap-1 font-mono text-sm" data-testid="backup-codes">
              {enrolment.backupCodes.map((code) => (
                <li key={code}>{code}</li>
              ))}
            </ul>
          </CardContent>
        </Card>
        <Button
          onClick={() => {
            router.push('/');
            router.refresh();
          }}
        >
          I have stored them: continue
        </Button>
      </div>
    );
  }

  return (
    <div className="grid gap-4 sm:grid-cols-[auto_1fr]">
      <div className="grid justify-items-center gap-2">
        {/* A data: URL drawn locally; next/image would add nothing here. */}
        <img src={enrolment.qr} alt="QR code for your authenticator app" width={192} height={192} />
      </div>
      <form onSubmit={confirm} className="grid max-w-sm content-start gap-4">
        <p className="text-sm">
          Scan the code with an authenticator app, or enter this key by hand:
        </p>
        <p
          className="break-all rounded-md bg-muted p-2 font-mono text-sm"
          data-testid="totp-secret"
        >
          {enrolment.secret}
        </p>
        {error ? <Alert variant="destructive">{error}</Alert> : null}
        <Field id="code" label="Code from the app">
          <Input
            id="code"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9 ]{6,7}"
            maxLength={7}
            required
          />
        </Field>
        <Button type="submit" disabled={busy}>
          {busy ? 'Checking…' : 'Turn on the second factor'}
        </Button>
      </form>
    </div>
  );
}
