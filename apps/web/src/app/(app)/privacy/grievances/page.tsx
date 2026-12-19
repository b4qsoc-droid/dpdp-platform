import type { Schemas } from '@dpdp/shared-types';
import {
  Badge,
  Button,
  Card,
  CardContent,
  EmptyState,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { Field } from '@/components/field';
import { LoadError, MoreLink, PageHeader } from '@/components/consent/page-bits';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { humanize, statusVariant } from '@/lib/labels';
import { memberOptions } from '@/lib/people';
import { requireWorkspace } from '@/lib/session';

export const metadata: Metadata = { title: 'Grievances' };

const STATUSES: Schemas['GrievanceStatus'][] = [
  'RECEIVED',
  'ASSIGNED',
  'IN_PROGRESS',
  'RESOLVED',
  'CLOSED',
];

export default async function GrievancesPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; overdue?: string; cursor?: string }>;
}) {
  const q = await searchParams;
  await requireWorkspace();
  const qs = new URLSearchParams({ limit: '25' });
  for (const k of ['status', 'overdue', 'cursor'] as const) if (q[k]) qs.set(k, q[k]);
  const [list, members] = await Promise.all([
    api<Schemas['GrievanceList']>('GET', `/api/v1/grievances?${qs}`),
    memberOptions(),
  ]);
  const who = new Map(members.map((m) => [m.value, m.label.split(' (')[0]]));
  const filters = new URLSearchParams(
    Object.entries(q).filter(([k, v]) => k !== 'cursor' && v) as [string, string][],
  ).toString();

  return (
    <div className="grid gap-6">
      <PageHeader
        title="Grievances"
        intro="Complaints raised by Data Principals in the privacy centre. Each has a due date set when it was received."
      />
      <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Filter grievances">
        <Field id="g-status" label="Status">
          <Select id="g-status" name="status" defaultValue={q.status ?? ''}>
            <option value="">Any</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {humanize(s)}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="g-overdue" label="Deadline">
          <Select id="g-overdue" name="overdue" defaultValue={q.overdue ?? ''}>
            <option value="">Any</option>
            <option value="true">Overdue only</option>
          </Select>
        </Field>
        <Button type="submit" variant="outline">
          Apply filters
        </Button>
      </form>
      {!list.data ? (
        <LoadError result={list} what="Grievances" />
      ) : list.data.data.length === 0 ? (
        <EmptyState title="No grievances match">
          {'Grievances appear here when a Data Principal raises one in the privacy centre.'}
        </EmptyState>
      ) : (
        <Card>
          <CardContent className="pt-6">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Reference</TableHead>
                  <TableHead>Category</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Received</TableHead>
                  <TableHead>Due</TableHead>
                  <TableHead>Assigned to</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody data-testid="grievance-rows">
                {list.data.data.map((g) => (
                  <TableRow key={g.id}>
                    <TableCell>
                      <Link className="text-primary underline" href={`/privacy/grievances/${g.id}`}>
                        {g.reference}
                      </Link>
                    </TableCell>
                    <TableCell>{humanize(g.category)}</TableCell>
                    <TableCell>
                      <Badge variant={statusVariant(g.status)}>{humanize(g.status)}</Badge>{' '}
                      {g.is_escalated ? <Badge variant="warning">Escalated</Badge> : null}
                    </TableCell>
                    <TableCell>{formatDate(g.received_at)}</TableCell>
                    <TableCell>
                      {formatDate(g.due_at)}{' '}
                      {g.is_overdue ? <Badge variant="destructive">Overdue</Badge> : null}
                    </TableCell>
                    <TableCell>
                      {g.assignee_user_id
                        ? (who.get(g.assignee_user_id) ?? 'A member')
                        : 'Unassigned'}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
      <MoreLink
        href={`/privacy/grievances${filters ? `?${filters}` : ''}`}
        cursor={list.data?.next_cursor}
      />
    </div>
  );
}
