'use client';

import { Alert, Button, Input, Select } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { portal, saveSession, type PortalPurpose } from '@/lib/portal-client';
import { portalLabel } from '@/lib/portal-label';
import { useT } from '@/i18n/client';

const MAX_ATTEMPTS = 5; // the server allows 5 tries per code (docs/openapi.yaml, verify/start)
const TAB: Record<PortalPurpose, string> = {
  manage_consent: 'consents',
  privacy_request: 'requests',
  grievance: 'grievances',
};

export function VerifyForm({
  slug,
  initialPurpose,
}: {
  slug: string;
  initialPurpose: PortalPurpose;
}) {
  const t = useT();
  const router = useRouter();
  const [purpose, setPurpose] = useState<PortalPurpose>(initialPurpose);
  const [verificationId, setVerificationId] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState(0);
  const [minutes, setMinutes] = useState(10);
  const [now, setNow] = useState(() => Date.now());
  const [left, setLeft] = useState(MAX_ATTEMPTS);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!verificationId) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [verificationId]);

  const expired = verificationId !== null && now >= expiresAt;
  const noneLeft = left <= 0;

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get('email') ?? '').trim();
    setBusy(true);
    setError(null);
    const res = await portal<{
      verification_id: string;
      expires_in_seconds: number;
      expires_at: string;
      attempts_remaining: number;
    }>('POST', slug, 'verify/start', { email, purpose, method: 'EMAIL_OTP' });
    setBusy(false);
    if (!res.ok || !res.data) {
      setError(
        res.status === 429
          ? t('portal.verify.rateLimited')
          : res.status === 503
            ? t('portal.verify.unavailable')
            : t('portal.verify.generic'),
      );
      return;
    }
    setVerificationId(res.data.verification_id);
    setExpiresAt(Date.parse(res.data.expires_at));
    setMinutes(Math.round(res.data.expires_in_seconds / 60));
    setNow(Date.now());
    setLeft(res.data.attempts_remaining);
  }

  async function complete(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get('code') ?? '').trim();
    setBusy(true);
    setError(null);
    const res = await portal<{
      csrf_token: string;
      purpose: PortalPurpose;
      expires_in_seconds: number;
    }>('POST', slug, 'verify/complete', { verification_id: verificationId, code });
    setBusy(false);
    if (!res.ok || !res.data) {
      // The server says how many tries are left (and until when); we only count if it did not.
      const body = res.raw as { attempts_remaining?: number; expires_at?: string } | null;
      setLeft(
        typeof body?.attempts_remaining === 'number' ? body.attempts_remaining : (n) => n - 1,
      );
      if (body?.expires_at) setExpiresAt(Date.parse(body.expires_at));
      setError(res.status === 429 ? t('portal.verify.rateLimited') : t('portal.verify.badCode'));
      return;
    }
    saveSession(slug, {
      csrf: res.data.csrf_token,
      purpose: res.data.purpose,
      ttlSeconds: res.data.expires_in_seconds,
    });
    router.push(`/p/${slug}/me?tab=${TAB[res.data.purpose]}`);
  }

  if (!verificationId) {
    return (
      <form
        method="post"
        onSubmit={start}
        className="grid gap-4 sm:max-w-md"
        data-testid="verify-start"
      >
        {error ? <Alert variant="destructive">{error}</Alert> : null}
        <Field id="purpose" label={t('portal.verify.purposeLabel')}>
          <Select
            id="purpose"
            value={purpose}
            onChange={(e) => setPurpose(e.target.value as PortalPurpose)}
          >
            {(['manage_consent', 'privacy_request', 'grievance'] as PortalPurpose[]).map((p) => (
              <option key={p} value={p}>
                {portalLabel(t, 'portal.verify.purposes', p)}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="email" label={t('portal.verify.emailLabel')} hint={t('portal.verify.emailHint')}>
          <Input
            id="email"
            name="email"
            type="email"
            required
            maxLength={254}
            autoComplete="email"
            aria-describedby="email-hint"
          />
        </Field>
        <p className="text-xs text-muted-foreground">{t('portal.verify.phoneNote')}</p>
        <div>
          <Button type="submit" disabled={busy}>
            {busy ? t('portal.verify.sending') : t('portal.verify.send')}
          </Button>
        </div>
      </form>
    );
  }

  return (
    <div className="grid gap-4 sm:max-w-md" data-testid="verify-code">
      <Alert variant="info" data-testid="verify-sent">
        {t('portal.verify.sentGeneric', { minutes })}
      </Alert>
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <p className="text-sm" aria-live="polite" data-testid="verify-status">
        {expired
          ? t('portal.verify.expired')
          : t('portal.verify.expiresAt', {
              time: new Date(expiresAt).toLocaleTimeString('en-GB', { timeStyle: 'short' }),
            })}{' '}
        {noneLeft
          ? t('portal.verify.noAttemptsLeft')
          : t('portal.verify.attempts', { left, max: MAX_ATTEMPTS })}
      </p>
      {!expired && !noneLeft ? (
        <form method="post" onSubmit={complete} className="grid gap-4">
          <Field id="code" label={t('portal.verify.codeLabel')} hint={t('portal.verify.codeHint')}>
            <Input
              id="code"
              name="code"
              inputMode="numeric"
              pattern="[0-9]{6}"
              maxLength={6}
              required
              autoComplete="one-time-code"
              aria-describedby="code-hint"
            />
          </Field>
          <div>
            <Button type="submit" disabled={busy}>
              {busy ? t('portal.verify.confirming') : t('portal.verify.confirm')}
            </Button>
          </div>
        </form>
      ) : null}
      <div>
        <Button variant="outline" onClick={() => setVerificationId(null)}>
          {t('portal.verify.newCode')}
        </Button>
      </div>
    </div>
  );
}
