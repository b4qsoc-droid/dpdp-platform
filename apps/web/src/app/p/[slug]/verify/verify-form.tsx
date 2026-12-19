'use client';

import { Alert, Button, Input, Select } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { portal, saveSession, type PortalPurpose } from '@/lib/portal-client';
import { S } from '@/lib/portal-strings';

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
  const router = useRouter();
  const [purpose, setPurpose] = useState<PortalPurpose>(initialPurpose);
  const [verificationId, setVerificationId] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState(0);
  const [minutes, setMinutes] = useState(10);
  const [now, setNow] = useState(() => Date.now());
  const [used, setUsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!verificationId) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [verificationId]);

  const expired = verificationId !== null && now >= expiresAt;
  const noneLeft = used >= MAX_ATTEMPTS;

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get('email') ?? '').trim();
    setBusy(true);
    setError(null);
    const res = await portal<{ verification_id: string; expires_in_seconds: number }>(
      'POST',
      slug,
      'verify/start',
      { email, purpose, method: 'EMAIL_OTP' },
    );
    setBusy(false);
    if (!res.ok || !res.data) {
      setError(
        res.status === 429
          ? S.verify.rateLimited
          : res.status === 503
            ? S.verify.unavailable
            : S.verify.generic,
      );
      return;
    }
    setVerificationId(res.data.verification_id);
    setExpiresAt(Date.now() + res.data.expires_in_seconds * 1000);
    setMinutes(Math.round(res.data.expires_in_seconds / 60));
    setNow(Date.now());
    setUsed(0);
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
      setUsed((n) => n + 1);
      setError(res.status === 429 ? S.verify.rateLimited : S.verify.badCode);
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
      <form onSubmit={start} className="grid gap-4 sm:max-w-md" data-testid="verify-start">
        {error ? <Alert variant="destructive">{error}</Alert> : null}
        <Field id="purpose" label={S.verify.purposeLabel}>
          <Select
            id="purpose"
            value={purpose}
            onChange={(e) => setPurpose(e.target.value as PortalPurpose)}
          >
            {(Object.keys(S.verify.purposes) as PortalPurpose[]).map((p) => (
              <option key={p} value={p}>
                {S.verify.purposes[p]}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="email" label={S.verify.emailLabel} hint={S.verify.emailHint}>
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
        <p className="text-xs text-muted-foreground">{S.verify.phoneNote}</p>
        <div>
          <Button type="submit" disabled={busy}>
            {busy ? S.verify.sending : S.verify.send}
          </Button>
        </div>
      </form>
    );
  }

  return (
    <div className="grid gap-4 sm:max-w-md" data-testid="verify-code">
      <Alert variant="info" data-testid="verify-sent">
        {S.verify.sentGeneric(minutes)}
      </Alert>
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <p className="text-sm" aria-live="polite" data-testid="verify-status">
        {expired
          ? S.verify.expired
          : S.verify.expiresAt(
              new Date(expiresAt).toLocaleTimeString('en-GB', { timeStyle: 'short' }),
            )}{' '}
        {noneLeft ? S.verify.noAttemptsLeft : S.verify.attempts(used, MAX_ATTEMPTS)}
      </p>
      {!expired && !noneLeft ? (
        <form onSubmit={complete} className="grid gap-4">
          <Field id="code" label={S.verify.codeLabel} hint={S.verify.codeHint}>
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
              {busy ? S.verify.confirming : S.verify.confirm}
            </Button>
          </div>
        </form>
      ) : null}
      <div>
        <Button variant="outline" onClick={() => setVerificationId(null)}>
          {S.verify.newCode}
        </Button>
      </div>
    </div>
  );
}
