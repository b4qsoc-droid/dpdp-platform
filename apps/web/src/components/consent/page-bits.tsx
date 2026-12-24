import { Alert } from '@dpdp/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { ApiResult } from '@/lib/api';
import { describeError } from '@/lib/client-api';
import { failPage } from '@/lib/page-status';
import { getT } from '@/i18n/server';

export function PageHeader({
  title,
  intro,
  children,
}: {
  title: string;
  intro?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold">{title}</h1>
        {intro ? <p className="text-sm text-muted-foreground">{intro}</p> : null}
      </div>
      {children}
    </div>
  );
}

/**
 * What a screen shows when the API did not return the data. The page answers with the API's status
 * (failPage): 404 is the not-found page, 403 the access-denied notice, and a 5xx is an error, HTTP 500
 * and the error page, never a "no access" notice or a sentence on a 200 page. Any other refusal (a rate
 * limit, a suspended workspace...) is the catalogue sentence for the API's error code, on the page.
 */
export async function LoadError({ result, what }: { result: ApiResult<unknown>; what: string }) {
  if (result.status >= 500 || [401, 403, 404].includes(result.status)) failPage(result);
  const t = await getT();
  return (
    <Alert variant="destructive" data-testid="load-error">
      {t('consent.shared.loadFailed', {
        what,
        // The API's error code picks the catalogue sentence; the raw API message is shown only in English.
        detail: describeError(
          t,
          {
            ok: false,
            status: result.status,
            data: null,
            code: result.error?.code ?? null,
            message: result.error?.message ?? null,
          },
          t('consent.shared.unexpectedError'),
        ),
      })}
    </Alert>
  );
}

export async function MoreLink({
  href,
  cursor,
}: {
  href: string;
  cursor: string | null | undefined;
}) {
  const t = await getT();
  if (!cursor) return null;
  const url = `${href}${href.includes('?') ? '&' : '?'}cursor=${encodeURIComponent(cursor)}`;
  return (
    <Link href={url} className="text-sm text-primary underline">
      {t('consent.shared.showMore')}
    </Link>
  );
}
