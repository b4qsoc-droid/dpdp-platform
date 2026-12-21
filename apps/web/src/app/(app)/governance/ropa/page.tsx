import type { Schemas } from '@dpdp/shared-types';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  buttonVariants,
} from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { AccessDenied } from '@/components/access-denied';
import { RopaStatusBadge } from '@/components/governance/badges';
import { getT } from '@/i18n/server';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { LAWFUL_GROUND_LABEL_KEY, clauseLetter, cursorParam } from '@/lib/governance';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { ExportButton } from './export-button';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('governance.ropa.title') };
}

const PAGE = 25;

export default async function RopaPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string }>;
}) {
  const { membership } = await requireWorkspace();
  const t = await getT();
  const cursor = cursorParam((await searchParams).cursor);
  const ropa = await api<Schemas['RopaPage']>(
    'GET',
    `/api/v1/ropa?limit=${PAGE}${cursor ? `&cursor=${cursor}` : ''}`,
  );
  if (!ropa.data) return <AccessDenied what={t('governance.ropa.theRegister')} />;
  const list = ropa.data.data;
  const mayCreate = roleMay(membership.role, 'create', 'ropa');
  const mayExport = roleMay(membership.role, 'export', 'ropa');

  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{t('governance.ropa.title')}</h1>
          <p className="text-sm text-muted-foreground">{t('governance.ropa.intro')}</p>
        </div>
        <div className="flex gap-2">
          {mayExport ? <ExportButton /> : null}
          {mayCreate ? (
            <Link href="/governance/ropa/new" className={buttonVariants({})}>
              {t('governance.ropa.newRecord')}
            </Link>
          ) : null}
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t.plural('governance.ropa.onThisPage', list.length)}</CardTitle>
          <CardDescription>{t('governance.ropa.limits')}</CardDescription>
        </CardHeader>
        <CardContent>
          {list.length === 0 ? (
            <EmptyState title={cursor ? t('governance.ropa.noMore') : t('governance.ropa.noneYet')}>
              {cursor ? null : mayCreate ? t('governance.ropa.createFirst') : null}
            </EmptyState>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('governance.ropa.colName')}</TableHead>
                  <TableHead>{t('governance.ropa.colGround')}</TableHead>
                  <TableHead>{t('governance.ropa.colSystems')}</TableHead>
                  <TableHead>{t('governance.ropa.colRecipients')}</TableHead>
                  <TableHead>{t('governance.ropa.colCrossBorder')}</TableHead>
                  <TableHead>{t('governance.inventory.colStatus')}</TableHead>
                  <TableHead>{t('governance.ropa.colNextReview')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody data-testid="ropa-rows">
                {list.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="font-medium">{r.name}</TableCell>
                    <TableCell>
                      {t(LAWFUL_GROUND_LABEL_KEY[r.lawful_ground])}
                      {r.legitimate_use_clause ? (
                        <div className="text-xs text-muted-foreground">
                          {t('governance.ropa.clause', {
                            letter: clauseLetter(r.legitimate_use_clause),
                          })}
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell>{r.data_asset_ids.length}</TableCell>
                    <TableCell>{r.recipient_ids.length}</TableCell>
                    <TableCell>
                      {r.involves_cross_border
                        ? r.cross_border_country_codes.join(', ')
                        : t('governance.ropa.no')}
                    </TableCell>
                    <TableCell>
                      <RopaStatusBadge status={r.status} />
                    </TableCell>
                    <TableCell>{formatDate(r.next_review_at)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <nav aria-label={t('governance.pages')} className="mt-3 flex gap-4 text-sm">
            {cursor ? (
              <Link className="text-primary underline" href="/governance/ropa">
                {t('governance.firstPage')}
              </Link>
            ) : null}
            {ropa.data.next_cursor ? (
              <Link
                className="text-primary underline"
                href={`/governance/ropa?cursor=${ropa.data.next_cursor}`}
              >
                {t('governance.nextPage')}
              </Link>
            ) : null}
          </nav>
        </CardContent>
      </Card>
    </div>
  );
}
