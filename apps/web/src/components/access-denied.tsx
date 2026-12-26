import { Alert } from '@dpdp/ui';
import { forbidden } from 'next/navigation';
import { getT } from '@/i18n/server';

/**
 * A page, or part of one, the member's role does not include (the API answered 403, or the role
 * plainly lacks the module). Rendering it calls Next's forbidden(): the response is HTTP 403 and the
 * nearest forbidden.tsx shows `AccessDeniedNotice` instead of the page, so monitoring and release
 * gates see the real status rather than a 200 page that says "no access".
 *
 * Only for pages whose existence may be known (workspace modules in the product's navigation). An
 * object the visitor may not see, or a console that must stay hidden (/admin), is notFound() instead.
 * `what` names what was refused at the call site; the boundary cannot receive it, so it is not shown.
 */
export const AccessDenied: (props: { what: string }) => never = () => forbidden();

/** The notice forbidden.tsx renders. */
export async function AccessDeniedNotice() {
  const t = await getT();
  return (
    <Alert variant="warning" data-testid="access-denied">
      <p className="font-medium">{t('accessDenied.title')}</p>
      <p className="mt-1 text-muted-foreground">{t('accessDenied.body')}</p>
    </Alert>
  );
}
