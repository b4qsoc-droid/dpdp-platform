import type { Metadata } from 'next';
import Link from 'next/link';
import { getServer } from '@/lib/server';
import { ResendVerification } from './resend';

export const metadata: Metadata = { title: 'Check your email' };

export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ email?: string; next?: string }>;
}) {
  const { email } = await searchParams;
  const local = new URL(getServer().env.APP_BASE_URL).hostname === 'localhost';
  return (
    <div className="grid gap-4">
      <h1 className="text-xl font-semibold">Check your email</h1>
      <p className="text-sm">
        {email
          ? 'We sent a confirmation link to the address you entered.'
          : 'Open the confirmation link we emailed you.'}{' '}
        You cannot sign in until you have confirmed it. The link is valid for 24 hours.
      </p>
      {local ? (
        <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">
          Local development: email is not delivered anywhere. Open Mailpit at{' '}
          <span className="font-mono">http://localhost:18025</span> to read it.
        </p>
      ) : null}
      {email ? <ResendVerification email={email} /> : null}
      <Link className="text-sm text-primary underline" href="/sign-in">
        Back to sign in
      </Link>
    </div>
  );
}
