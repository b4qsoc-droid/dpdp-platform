import type { Schemas } from '@dpdp/shared-types';
import {
  Badge,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { AccessDenied } from '@/components/access-denied';
import { ApplicabilityBadge, StatusBadge } from '@/components/compliance/badges';
import { api } from '@/lib/api';
import { loadCompliance, memberNames, STATUS_LABEL } from '@/lib/compliance';
import { formatDate } from '@/lib/format';
import { requireWorkspace } from '@/lib/session';

export const metadata: Metadata = { title: 'Controls' };

const STATUSES = Object.keys(STATUS_LABEL) as Array<Schemas['ControlStatus']>;

export default async function ControlsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  await requireWorkspace();
  const compliance = await loadCompliance();
  if (compliance.state !== 'ready') return null;
  const { status } = await searchParams;
  const filter = STATUSES.find((s) => s === status);
  const [controls, names] = await Promise.all([
    api<Schemas['ComplianceControlPage']>(
      'GET',
      `/api/v1/controls?limit=100${filter ? `&status=${filter}` : ''}`,
    ),
    memberNames(),
  ]);
  if (!controls.data) return <AccessDenied what="the controls" />;
  const list = controls.data.data;

  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-2xl font-semibold">Controls</h1>
        <p className="text-sm text-muted-foreground">
          The controls your answers produced. A status is entered and reviewed by people in this
          workspace; &quot;Verified&quot; needs accepted evidence.
        </p>
      </div>

      <div className="flex flex-wrap gap-2 text-sm" aria-label="Filter by status">
        <Link href="/compliance/controls">
          <Badge variant={filter ? 'outline' : 'default'}>All</Badge>
        </Link>
        {STATUSES.map((s) => (
          <Link key={s} href={`/compliance/controls?status=${s}`}>
            <Badge variant={filter === s ? 'default' : 'outline'}>{STATUS_LABEL[s]}</Badge>
          </Link>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>
            {list.length} control{list.length === 1 ? '' : 's'}
            {controls.data.next_cursor ? ' (first 100 shown)' : ''}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {list.length === 0 ? (
            <EmptyState title={filter ? 'No controls with this status' : 'No controls yet'}>
              {filter ? null : 'Start an assessment from the overview to create them.'}
            </EmptyState>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Control</TableHead>
                  <TableHead>Rule 6</TableHead>
                  <TableHead>Applies?</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Owner</TableHead>
                  <TableHead>Due</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody data-testid="control-rows">
                {list.map((c) => (
                  <TableRow key={c.id} data-testid={`control-${c.code}`}>
                    <TableCell>
                      <Link
                        className="font-medium text-primary underline"
                        href={`/compliance/controls/${c.id}`}
                      >
                        {c.code}
                      </Link>
                      <div className="text-xs text-muted-foreground">
                        {c.title}
                        {c.is_mandatory ? ' · mandatory' : ' · optional'}
                      </div>
                    </TableCell>
                    <TableCell>{c.rule6_clause ?? '–'}</TableCell>
                    <TableCell>
                      <ApplicabilityBadge value={c.applicability} />
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={c.status} />
                    </TableCell>
                    <TableCell>
                      {c.owner_user_id
                        ? (names.get(c.owner_user_id) ?? 'A team member')
                        : 'Unassigned'}
                    </TableCell>
                    <TableCell>{formatDate(c.due_at)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
