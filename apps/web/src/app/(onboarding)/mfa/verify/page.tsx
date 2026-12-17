import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { homePath, requireMe } from '@/lib/session';
import { MfaVerifyForm } from './mfa-verify-form';

export const metadata: Metadata = { title: 'Second-factor check' };

export default async function MfaVerifyPage() {
  const me = await requireMe();
  if (!me.session.two_factor_enabled) redirect('/mfa/setup');
  if (me.session.mfa_verified) redirect(await homePath(me));
  return (
    <div className="grid max-w-sm gap-4">
      <div>
        <h1 className="text-xl font-semibold">Second-factor check</h1>
        <p className="text-sm text-muted-foreground">
          This session has not passed the second-factor check your role requires. Enter the current
          code from your authenticator app.
        </p>
      </div>
      <MfaVerifyForm />
    </div>
  );
}
