import { Alert } from '@dpdp/ui';
import Link from 'next/link';
import { getT } from '@/i18n/server';

/**
 * Shown where the visitor has submitted something that a different person must approve (purposes,
 * evidence). A workspace with a single approver would otherwise stop at "another person must approve
 * this" with no next step (U13). The link to Team is shown only to a role that can invite people.
 */
export async function SecondApproverHint({ mayInvite }: { mayInvite: boolean }) {
  const t = await getT();
  return (
    <Alert variant="info" data-testid="second-approver-hint">
      {mayInvite ? (
        <>
          {t('secondApprover.invite')}{' '}
          <Link className="font-medium text-primary underline" href="/settings/team">
            {t('secondApprover.teamLink')}
          </Link>
        </>
      ) : (
        t('secondApprover.askAdmin')
      )}
    </Alert>
  );
}
