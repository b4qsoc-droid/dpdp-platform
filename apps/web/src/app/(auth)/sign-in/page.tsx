import { Alert } from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { safeNext } from '@/lib/safe-next';
import { getMe, homePath } from '@/lib/session';
import { SignInForm } from './sign-in-form';

export const metadata: Metadata = { title: 'Sign in' };

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; verified?: string }>;
}) {
  const params = await searchParams;
  const next = safeNext(params.next);
  const me = await getMe();
  if (me) redirect(next ?? (await homePath(me)));
  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-xl font-semibold">Sign in</h1>
        <p className="text-sm text-muted-foreground">
          Sessions end after 8 hours, or after 30 minutes without activity.
        </p>
      </div>
      {params.verified ? (
        <Alert variant="success">Your email address is confirmed. You can sign in now.</Alert>
      ) : null}
      <SignInForm next={next} />
      <p className="text-sm text-muted-foreground">
        New here?{' '}
        <Link
          className="text-primary underline"
          href={next ? `/sign-up?next=${encodeURIComponent(next)}` : '/sign-up'}
        >
          Create an account
        </Link>
      </p>
    </div>
  );
}
