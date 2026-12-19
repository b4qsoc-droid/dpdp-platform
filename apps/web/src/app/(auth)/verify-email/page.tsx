import type { Metadata } from 'next';
import Link from 'next/link';
import { getServer } from '@/lib/server';
import { ResendVerification } from './resend';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.checkYourEmail') };
}

export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ email?: string; next?: string }>;
}) {
  const { email } = await searchParams;
  const local = new URL(getServer().env.APP_BASE_URL).hostname === 'localhost';
  const t = await getT();
  return (
    <div className="grid gap-4">
      <h1 className="text-xl font-semibold">{t('verifyEmail.title')}</h1>
      <p className="text-sm">
        {email ? t('verifyEmail.sent') : t('verifyEmail.open')} {t('verifyEmail.validity')}
      </p>
      {local ? (
        <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">
          {t.rich('verifyEmail.localMailpit', {
            mono: (chunks) => <span className="font-mono">{chunks}</span>,
          })}
        </p>
      ) : null}
      {email ? <ResendVerification email={email} /> : null}
      <Link className="text-sm text-primary underline" href="/sign-in">
        {t('verifyEmail.back')}
      </Link>
    </div>
  );
}
