import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { safeNext } from '@/lib/safe-next';
import { getMe, homePath } from '@/lib/session';
import { SignUpForm } from './sign-up-form';

export const metadata: Metadata = { title: 'Create your account' };

export default async function SignUpPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const me = await getMe();
  if (me) redirect(await homePath(me));
  const next = safeNext((await searchParams).next);
  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-xl font-semibold">Create your account</h1>
        <p className="text-sm text-muted-foreground">
          You will confirm your email address first. Then you set up a second factor, accept the
          agreements and create your workspace.
        </p>
      </div>
      <SignUpForm next={next} />
      <p className="text-sm text-muted-foreground">
        Already registered?{' '}
        <Link
          className="text-primary underline"
          href={next ? `/sign-in?next=${encodeURIComponent(next)}` : '/sign-in'}
        >
          Sign in
        </Link>
      </p>
    </div>
  );
}
