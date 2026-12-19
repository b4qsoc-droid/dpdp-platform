import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { homePath, requireMe } from '@/lib/session';
import { MfaVerifyForm } from './mfa-verify-form';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.secondFactorCheck') };
}

export default async function MfaVerifyPage() {
  const me = await requireMe();
  if (!me.session.two_factor_enabled) redirect('/mfa/setup');
  if (me.session.mfa_verified) redirect(await homePath(me));
  const t = await getT();
  return (
    <div className="grid max-w-sm gap-4">
      <div>
        <h1 className="text-xl font-semibold">{t('mfa.verifyTitle')}</h1>
        <p className="text-sm text-muted-foreground">{t('mfa.verifyIntro')}</p>
      </div>
      <MfaVerifyForm />
    </div>
  );
}
