import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { safeNext } from '@/lib/safe-next';
import { getMe, homePath } from '@/lib/session';
import { SignUpForm } from './sign-up-form';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.createYourAccount') };
}

export default async function SignUpPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const me = await getMe();
  if (me) redirect(await homePath(me));
  const next = safeNext((await searchParams).next);
  const t = await getT();
  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-xl font-semibold">{t('signUp.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('signUp.intro')}</p>
      </div>
      <SignUpForm next={next} />
      <p className="text-sm text-muted-foreground">
        {t('signUp.alreadyRegistered')}{' '}
        <Link
          className="text-primary underline"
          href={next ? `/sign-in?next=${encodeURIComponent(next)}` : '/sign-in'}
        >
          {t('signUp.signIn')}
        </Link>
      </p>
    </div>
  );
}
