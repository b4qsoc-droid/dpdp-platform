import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { homePath, requireMe } from '@/lib/session';
import { MfaSetup } from './mfa-setup';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.setUpYourSecondFactor') };
}

export default async function MfaSetupPage() {
  const me = await requireMe();
  if (me.session.two_factor_enabled && me.session.mfa_verified) redirect(await homePath(me));
  if (me.session.two_factor_enabled) redirect('/mfa/verify');
  const t = await getT();
  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-xl font-semibold">{t('mfa.setupTitle')}</h1>
        <p className="text-sm text-muted-foreground">{t('mfa.setupIntro')}</p>
      </div>
      <MfaSetup />
    </div>
  );
}
