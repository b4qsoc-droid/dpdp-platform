import Link from 'next/link';
import { AccessDeniedNotice } from '@/components/access-denied';
import { getT } from '@/i18n/server';

/**
 * HTTP 403 outside the workspace shell (the staff console's pages for a staff role that lacks the
 * action). Non-staff never get here for /admin: requireStaff() answers 404 so the console stays hidden.
 */
export default async function Forbidden() {
  const t = await getT();
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-3 px-4">
      <AccessDeniedNotice />
      <Link className="text-sm text-primary underline" href="/">
        {t('notFound.back')}
      </Link>
    </main>
  );
}
