import { Alert } from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { safeNext } from '@/lib/safe-next';
import { getMe, homePath } from '@/lib/session';
import { SignInForm } from './sign-in-form';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.signIn') };
}

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; verified?: string }>;
}) {
  const params = await searchParams;
  const next = safeNext(params.next);
  const me = await getMe();
  if (me) redirect(next ?? (await homePath(me)));
  const t = await getT();
  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-xl font-semibold">{t('signIn.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('signIn.sessionNote')}</p>
      </div>
      {params.verified ? <Alert variant="success">{t('signIn.verified')}</Alert> : null}
      <SignInForm next={next} />
      <Link className="text-sm text-primary underline" href="/forgot-password">
        {t('signIn.forgotPassword')}
      </Link>
      <p className="text-sm text-muted-foreground">
        {t('signIn.newHere')}{' '}
        <Link
          className="text-primary underline"
          href={next ? `/sign-up?next=${encodeURIComponent(next)}` : '/sign-up'}
        >
          {t('signIn.createAccount')}
        </Link>
      </p>
    </div>
  );
}
