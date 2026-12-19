'use client';

import { Alert } from '@dpdp/ui';
import { useT } from '@/i18n/client';

/** What a page shows when the API answered 403/404 for something the visitor tried to read. */
export function AccessDenied({ what }: { what: string }) {
  const t = useT();
  return (
    <Alert variant="warning" data-testid="access-denied">
      <p className="font-medium">{t('accessDenied.title', { what })}</p>
      <p className="mt-1 text-muted-foreground">{t('accessDenied.body')}</p>
    </Alert>
  );
}
