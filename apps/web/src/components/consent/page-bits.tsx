import { Alert } from '@dpdp/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { AccessDenied } from '@/components/access-denied';
import type { ApiResult } from '@/lib/api';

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
export function LoadError({ result, what }: { result: ApiResult<unknown>; what: string }) {
  if (result.status === 403 || result.status === 404) return <AccessDenied what={what} />;
  return (
    <Alert variant="destructive" data-testid="load-error">
      {what} could not be loaded ({result.error?.message ?? 'unexpected error'}). Reload the page;
      if it keeps failing, contact support.
    </Alert>
  );
}

export function MoreLink({ href, cursor }: { href: string; cursor: string | null | undefined }) {
  if (!cursor) return null;
  const url = `${href}${href.includes('?') ? '&' : '?'}cursor=${encodeURIComponent(cursor)}`;
  return (
    <Link href={url} className="text-sm text-primary underline">
      Show more
    </Link>
  );
}
