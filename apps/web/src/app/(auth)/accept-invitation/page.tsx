import { Alert } from '@dpdp/ui';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getMe } from '@/lib/session';
import { AcceptInvitation } from './accept-invitation';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.acceptYourInvitation') };
}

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
  const t = await getT();
  if (!token || token.length > 200) {
    return (
      <div className="grid gap-3">
        <h1 className="text-xl font-semibold">{t('acceptInvitation.title')}</h1>
        <Alert variant="destructive">{t('acceptInvitation.incomplete')}</Alert>
      </div>
    );
  }
  const me = await getMe();
  if (!me) redirect(`/sign-in?next=${encodeURIComponent(`/accept-invitation?token=${token}`)}`);
  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-xl font-semibold">{t('acceptInvitation.title')}</h1>
        <p className="text-sm text-muted-foreground">
          {t.rich(
            'acceptInvitation.signedInAs',
            { email: (chunks) => <span data-testid="invitee-email">{chunks}</span> },
            { email: me.user.email },
          )}
        </p>
      </div>
      <AcceptInvitation token={token} />
    </div>
  );
}
