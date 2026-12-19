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

export const metadata: Metadata = { title: 'Rights requests' };

const STATUSES: Schemas['PrivacyRequestStatus'][] = [
  'RECEIVED',
  'IDENTITY_PENDING',
  'VERIFIED',
  'ASSIGNED',
  'IN_PROGRESS',
  'ACTION_APPROVED',
  'REFUSED',
  'RESPONDED',
  'CLOSED',
];
const TYPES: Schemas['PrivacyRequestType'][] = [
  'ACCESS',
  'CORRECTION',
  'COMPLETION',
  'UPDATING',
  'ERASURE',
  'NOMINATION',
];

export default async function RequestsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; type?: string; overdue?: string; cursor?: string }>;
}) {
  const q = await searchParams;
  const { membership } = await requireWorkspace();
  const qs = new URLSearchParams({ limit: '25' });
  for (const k of ['status', 'type', 'overdue', 'cursor'] as const) {
    if (q[k]) qs.set(k, q[k]);
  }
  const [list, members] = await Promise.all([
    api<Schemas['PrivacyRequestList']>('GET', `/api/v1/privacy-requests?${qs}`),
    memberOptions(),
  ]);
  const who = new Map(members.map((m) => [m.value, m.label.split(' (')[0]]));
  const filters = new URLSearchParams(
    Object.entries(q).filter(([k, v]) => k !== 'cursor' && v) as [string, string][],
  ).toString();

  return (
    <div className="grid gap-6">
      <PageHeader
        title="Rights requests"
        intro={
          membership.role === 'DEPARTMENT_OWNER'
            ? 'You see only requests assigned to you.'
            : 'Requests from Data Principals: access, correction, completion, updating, erasure and nomination.'
        }
      />
      <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Filter requests">
        <Field id="f-status" label="Status">
          <Select id="f-status" name="status" defaultValue={q.status ?? ''}>
            <option value="">Any</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {humanize(s)}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="f-type" label="Type">
          <Select id="f-type" name="type" defaultValue={q.type ?? ''}>
            <option value="">Any</option>
            {TYPES.map((s) => (
              <option key={s} value={s}>
                {humanize(s)}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="f-overdue" label="Deadline">
          <Select id="f-overdue" name="overdue" defaultValue={q.overdue ?? ''}>
            <option value="">Any</option>
            <option value="true">Overdue only</option>
          </Select>
        </Field>
        <Button type="submit" variant="outline">
          Apply filters
        </Button>
      </form>

      {!list.data ? (
        <LoadError result={list} what="Rights requests" />
      ) : list.data.data.length === 0 ? (
        <EmptyState title="No requests match">
          {'Requests appear here when a Data Principal submits one in the privacy centre.'}
        </EmptyState>
      ) : (
        <Card>
          <CardContent className="pt-6">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Reference</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Received</TableHead>
                  <TableHead>Due</TableHead>
                  <TableHead>Assigned to</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody data-testid="request-rows">
                {list.data.data.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell>
                      <Link className="text-primary underline" href={`/privacy/requests/${r.id}`}>
                        {r.reference}
                      </Link>
                    </TableCell>
                    <TableCell>{humanize(r.type)}</TableCell>
                    <TableCell>
                      <Badge variant={statusVariant(r.status)}>{humanize(r.status)}</Badge>{' '}
                      {r.is_escalated ? <Badge variant="warning">Escalated</Badge> : null}
                    </TableCell>
                    <TableCell>{formatDate(r.received_at)}</TableCell>
                    <TableCell>
                      {r.sla_configured ? formatDate(r.due_at) : 'No deadline set'}{' '}
                      {r.is_overdue ? <Badge variant="destructive">Overdue</Badge> : null}
                    </TableCell>
                    <TableCell>
                      {r.assignee_user_id
                        ? (who.get(r.assignee_user_id) ?? 'A member')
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
        href={`/privacy/requests${filters ? `?${filters}` : ''}`}
        cursor={list.data?.next_cursor}
      />
    </div>
  );
}
