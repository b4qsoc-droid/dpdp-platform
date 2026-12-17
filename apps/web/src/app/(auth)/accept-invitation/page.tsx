import { Alert } from '@dpdp/ui';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getMe } from '@/lib/session';
import { AcceptInvitation } from './accept-invitation';

export const metadata: Metadata = { title: 'Accept your invitation' };

/**
 * The link in the invitation email. The token stays in the URL only until it is used; the page asks
 * the visitor to sign in (or create the account for the invited address) and come back here.
 */
export default async function AcceptInvitationPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;
  if (!token || token.length > 200) {
    return (
      <div className="grid gap-3">
        <h1 className="text-xl font-semibold">Accept your invitation</h1>
        <Alert variant="destructive">
          This link is incomplete. Open the link from the invitation email again.
        </Alert>
      </div>
    );
  }
  const me = await getMe();
  if (!me) redirect(`/sign-in?next=${encodeURIComponent(`/accept-invitation?token=${token}`)}`);
  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-xl font-semibold">Accept your invitation</h1>
        <p className="text-sm text-muted-foreground">
          You are signed in as <span data-testid="invitee-email">{me.user.email}</span>. The
          invitation works only for the address it was sent to.
        </p>
      </div>
      <AcceptInvitation token={token} />
    </div>
  );
}
