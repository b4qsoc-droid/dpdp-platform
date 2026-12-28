import type { Metadata } from 'next';
import { ResetPasswordForm } from './reset-password-form';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.resetPassword') };
}

/**
 * Public: the page the emailed link opens (`/reset-password?token=…`, auth.ts). Whether the token is
 * still valid is known only when Better Auth is asked to use it, so the page answers 200 and the form
 * reports an invalid, used or expired link. No sign-in check: someone signed in may reset too, and the
 * reset signs every session out.
 */
export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const { token } = await searchParams;
  const t = await getT();
  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-xl font-semibold">{t('resetPassword.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('resetPassword.intro')}</p>
      </div>
      <ResetPasswordForm token={typeof token === 'string' && token ? token : null} />
    </div>
  );
}
