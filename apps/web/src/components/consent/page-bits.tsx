import { Alert } from '@dpdp/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { AccessDenied } from '@/components/access-denied';
import type { ApiResult } from '@/lib/api';
import { describeError } from '@/lib/client-api';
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

/** What a screen shows when the API did not return the data: 403/404 vs. a real failure. */
export async function LoadError({ result, what }: { result: ApiResult<unknown>; what: string }) {
  const t = await getT();
  if (result.status === 403 || result.status === 404) return <AccessDenied what={what} />;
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
