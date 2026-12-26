'use client';

import { Alert, Button, Card, CardContent, Input } from '@dpdp/ui';
import QRCode from 'qrcode';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';

interface Enrolment {
  secret: string;
  qr: string;
  backupCodes: string[];
}

export function MfaSetup() {
  const t = useT();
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
          ? t('mfa.wrongPassword')
          : describeError(t, result, t('mfa.startFailed')),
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
          ? t('mfa.codeInvalidFromApp')
          : describeError(t, result, t('mfa.codeFailed')),
      );
      return;
    }
    setVerified(true);
  }

  if (!enrolment) {
    return (
      <form method="post" onSubmit={start} className="grid max-w-sm gap-4">
        {error ? <Alert variant="destructive">{error}</Alert> : null}
        <Field id="password" label={t('mfa.confirmPassword')} hint={t('mfa.confirmPasswordHint')}>
          <Input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
          />
        </Field>
        <Button type="submit" disabled={busy}>
          {busy ? t('mfa.starting') : t('mfa.continue')}
        </Button>
      </form>
    );
  }

  if (verified) {
    return (
      <div className="grid gap-4">
        <Alert variant="success">{t('mfa.setUpDone')}</Alert>
        <Card>
          <CardContent className="grid gap-2 p-4">
            <h2 className="text-sm font-semibold">{t('mfa.backupCodes')}</h2>
            <p className="text-sm text-muted-foreground">{t('mfa.backupCodesNote')}</p>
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
          {t('mfa.storedContinue')}
        </Button>
      </div>
    );
  }

  return (
    <div className="grid gap-4 sm:grid-cols-[auto_1fr]">
      <div className="grid justify-items-center gap-2">
        {/* A data: URL drawn locally; next/image would add nothing here. */}
        <img src={enrolment.qr} alt={t('mfa.qrAlt')} width={192} height={192} />
      </div>
      <form method="post" onSubmit={confirm} className="grid max-w-sm content-start gap-4">
        <p className="text-sm">{t('mfa.scanOrEnter')}</p>
        <p
          className="break-all rounded-md bg-muted p-2 font-mono text-sm"
          data-testid="totp-secret"
        >
          {enrolment.secret}
        </p>
        {error ? <Alert variant="destructive">{error}</Alert> : null}
        <Field id="code" label={t('mfa.codeFromApp')}>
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
          {busy ? t('mfa.checking') : t('mfa.turnOn')}
        </Button>
      </form>
    </div>
  );
}
