import type { Schemas } from '@dpdp/shared-types';
import { Badge, Card, CardContent, CardHeader, CardTitle } from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { CaseActions, CaseCommunications, CaseTimeline } from '@/components/consent/case-view';
import { LoadError, PageHeader } from '@/components/consent/page-bits';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { humanize, statusVariant } from '@/lib/labels';
import { memberOptions } from '@/lib/people';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';

export const metadata: Metadata = { title: 'Grievance' };

const NOT_SHOWN = 'Not recorded, or not shown to your role.';

export default async function GrievancePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { membership } = await requireWorkspace();
  const res = await api<Schemas['GrievanceDetail']>(
    'GET',
    `/api/v1/grievances/${encodeURIComponent(id)}`,
  );
  if (res.status === 404) notFound();
  if (!res.data) {
    return (
      <div className="grid gap-4">
        <PageHeader title="Grievance" />
        <LoadError result={res} what="This grievance" />
      </div>
    );
  }
  const g = res.data;
  const members = await memberOptions();
  const assignee = members.find((m) => m.value === g.assignee_user_id)?.label;
  const mayUpdate = roleMay(membership.role, 'update', 'grievances');

  return (
    <div className="grid gap-6">
      <PageHeader title={g.reference}>
        <Link href="/privacy/grievances" className="text-sm text-primary underline">
          Back to grievances
        </Link>
      </PageHeader>
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            {humanize(g.category)}
            <Badge variant={statusVariant(g.status)} data-testid="grievance-status">
              {humanize(g.status)}
            </Badge>
            {g.is_escalated ? <Badge variant="warning">Escalated</Badge> : null}
            {g.is_overdue ? <Badge variant="destructive">Overdue</Badge> : null}
          </CardTitle>
        </CardHeader>
        <CardContent className="grid gap-2 text-sm sm:grid-cols-2">
          <p>Received: {formatDateTime(g.received_at)}</p>
          <p>Due: {formatDateTime(g.due_at)}</p>
          <p>Assigned to: {assignee ?? (g.assignee_user_id ? 'A member' : 'Unassigned')}</p>
          <p>Complainant: {g.complainant_email ?? NOT_SHOWN}</p>
          <div className="sm:col-span-2">
            <p className="font-medium">Description</p>
            <p className="whitespace-pre-line" data-testid="grievance-description">
              {g.description ?? NOT_SHOWN}
            </p>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Actions</CardTitle>
        </CardHeader>
        <CardContent>
          {mayUpdate ? (
            <CaseActions
              kind="grievances"
              id={g.id}
              status={g.status}
              isEscalated={g.is_escalated}
              role={membership.role}
              members={members}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              Your role can read this grievance but not act on it.
            </p>
          )}
        </CardContent>
      </Card>
      <CaseCommunications items={g.communications} />
      <CaseTimeline events={g.events} />
    </div>
  );
}
