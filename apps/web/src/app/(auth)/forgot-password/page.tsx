import type { Metadata } from 'next';
import Link from 'next/link';
import { ForgotPasswordForm } from './forgot-password-form';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.forgotPassword') };
}

/** Public: asks Better Auth to email a reset link. The answer never says whether the account exists. */
export default async function ForgotPasswordPage() {
  const t = await getT();
  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-xl font-semibold">{t('forgotPassword.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('forgotPassword.intro')}</p>
      </div>
      <ForgotPasswordForm />
      <Link className="text-sm text-primary underline" href="/sign-in">
        {t('forgotPassword.back')}
      </Link>
    </div>
  );
}
