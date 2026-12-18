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
import { api } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { LAWFUL_GROUND_LABEL, clauseLabel, cursorParam } from '@/lib/governance';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { ExportButton } from './export-button';

export const metadata: Metadata = { title: 'Record of processing activities' };

const PAGE = 25;

export default async function RopaPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string }>;
}) {
  const { membership } = await requireWorkspace();
  const cursor = cursorParam((await searchParams).cursor);
  const ropa = await api<Schemas['RopaPage']>(
    'GET',
    `/api/v1/ropa?limit=${PAGE}${cursor ? `&cursor=${cursor}` : ''}`,
  );
  if (!ropa.data) return <AccessDenied what="the record of processing activities" />;
  const list = ropa.data.data;
  const mayCreate = roleMay(membership.role, 'create', 'ropa');
  const mayExport = roleMay(membership.role, 'export', 'ropa');

  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Record of processing activities</h1>
          <p className="text-sm text-muted-foreground">
            What personal data is processed, why, on what ground, where it is kept and who receives
            it.
          </p>
        </div>
        <div className="flex gap-2">
          {mayExport ? <ExportButton /> : null}
          {mayCreate ? (
            <Link href="/governance/ropa/new" className={buttonVariants({})}>
              New record
            </Link>
          ) : null}
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>
            {list.length} record{list.length === 1 ? '' : 's'} on this page
          </CardTitle>
          <CardDescription>
            The export holds names only, never personal data. Moving a record between draft, review
            and approved is not available in this screen yet.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {list.length === 0 ? (
            <EmptyState title={cursor ? 'No more records' : 'No records yet'}>
              {cursor ? null : mayCreate ? 'Create the first record with “New record”.' : null}
            </EmptyState>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Ground</TableHead>
                  <TableHead>Systems</TableHead>
                  <TableHead>Recipients</TableHead>
                  <TableHead>Cross-border</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Next review</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody data-testid="ropa-rows">
                {list.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="font-medium">{r.name}</TableCell>
                    <TableCell>
                      {LAWFUL_GROUND_LABEL[r.lawful_ground]}
                      {r.legitimate_use_clause ? (
                        <div className="text-xs text-muted-foreground">
                          {clauseLabel(r.legitimate_use_clause)}
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell>{r.data_asset_ids.length}</TableCell>
                    <TableCell>{r.recipient_ids.length}</TableCell>
                    <TableCell>
                      {r.involves_cross_border ? r.cross_border_country_codes.join(', ') : 'No'}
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
          <nav aria-label="Pages" className="mt-3 flex gap-4 text-sm">
            {cursor ? (
              <Link className="text-primary underline" href="/governance/ropa">
                First page
              </Link>
            ) : null}
            {ropa.data.next_cursor ? (
              <Link
                className="text-primary underline"
                href={`/governance/ropa?cursor=${ropa.data.next_cursor}`}
              >
                Next page
              </Link>
            ) : null}
          </nav>
        </CardContent>
      </Card>
    </div>
  );
}
