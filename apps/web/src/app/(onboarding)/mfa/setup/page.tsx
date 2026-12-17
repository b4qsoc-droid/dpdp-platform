import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { homePath, requireMe } from '@/lib/session';
import { MfaSetup } from './mfa-setup';

export const metadata: Metadata = { title: 'Set up your second factor' };

export default async function MfaSetupPage() {
  const me = await requireMe();
  if (me.session.two_factor_enabled && me.session.mfa_verified) redirect(await homePath(me));
  if (me.session.two_factor_enabled) redirect('/mfa/verify');
  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-xl font-semibold">Set up your second factor</h1>
        <p className="text-sm text-muted-foreground">
          Client admins, privacy officers, consultants, auditors and platform staff must use an
          authenticator app (TOTP) every time they sign in. Setting it up takes a minute.
        </p>
      </div>
      <MfaSetup />
    </div>
  );
}
