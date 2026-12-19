import type { Schemas } from '@dpdp/shared-types';
import {
  Alert,
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
} from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AccessDenied } from '@/components/access-denied';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { INCIDENT_NEXT, INCIDENT_STATUS_LABEL, SEVERITY_LABEL } from '@/lib/governance';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { CertInForm } from './cert-in-form';
import { DeadlineClock } from './clock';
import { ExtensionForm } from './extension-form';
import { NotificationsPanel } from './notifications-panel';
import { TransitionPanel } from './transition-panel';

export const metadata: Metadata = { title: 'Incident' };

export default async function IncidentPage({ params }: { params: Promise<{ id: string }> }) {
  const { membership } = await requireWorkspace();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [incident, notices] = await Promise.all([
    api<Schemas['Incident']>('GET', `/api/v1/incidents/${id}`),
    api<Schemas['IncidentNotificationList']>('GET', `/api/v1/incidents/${id}/notifications`),
  ]);
  if (incident.status === 404) notFound();
  if (!incident.data) return <AccessDenied what="this incident" />;
  const i = incident.data;
  const mayUpdate = roleMay(membership.role, 'update', 'incidents');
  const mayApprove = roleMay(membership.role, 'approve', 'incidents');
  const closed = i.status === 'CLOSED';
  const ruledOut = i.status === 'NOT_A_BREACH';
  const moves = (INCIDENT_NEXT[i.status] ?? []).filter((m) =>
    ['CONFIRMED_BREACH', 'NOT_A_BREACH', 'CLOSED'].includes(m.to) ? mayApprove : mayUpdate,
  );
  const extended = i.board_extension_until !== null;

  return (
    <div className="grid gap-6">
      <div>
        <p className="text-sm">
          <Link href="/governance/breach" className="underline">
            All incidents
          </Link>
        </p>
        <h1 className="mt-1 flex flex-wrap items-center gap-2 text-2xl font-semibold">
          {i.title}
          <Badge variant={closed ? 'secondary' : 'warning'}>
            {INCIDENT_STATUS_LABEL[i.status] ?? i.status}
          </Badge>
        </h1>
        <p className="text-sm text-muted-foreground">
          {i.reference} · severity {SEVERITY_LABEL[i.severity] ?? i.severity}
        </p>
      </div>

      <Card data-testid="clock-card">
        <CardHeader>
          <CardTitle>72-hour clock</CardTitle>
          <CardDescription>
            The platform sets the report deadline to 72 hours after the time you were aware, and
            shows a Board extension if one is recorded. It records the deadline; it does not decide
            whether a report is legally required.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-2 text-sm">
          <p className="text-xl font-semibold">
            <DeadlineClock dueAt={i.effective_report_due_at} stopped={closed || ruledOut} />
          </p>
          <p>
            Aware at {formatDateTime(i.aware_at)}. Report due{' '}
            <strong data-testid="due-at">{formatDateTime(i.effective_report_due_at)}</strong>
            {extended ? ` (original deadline ${formatDateTime(i.detailed_report_due_at)})` : ''}.
          </p>
          {extended ? (
            <p data-testid="extension-note">
              Board extension to {formatDateTime(i.board_extension_until)}, reference{' '}
              {i.board_extension_reference}.
            </p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Next step</CardTitle>
        </CardHeader>
        <CardContent>
          {mayUpdate ? (
            <TransitionPanel incidentId={i.id} moves={moves} />
          ) : (
            <p className="text-sm text-muted-foreground">Your role can read this incident only.</p>
          )}
          {i.status === 'NOTIFYING' ? (
            <p className="mt-3 text-sm text-muted-foreground">
              Closing needs a sent intimation and a sent detailed report to the Board, each with
              delivery proof. The platform tells you what is missing.
            </p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>CERT-In assessment</CardTitle>
          <CardDescription>
            A person records whether CERT-In reporting applies to this incident. The incident cannot
            be closed until it is recorded. The platform stores the answer; it does not decide it.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {mayUpdate && !closed ? (
            <CertInForm
              incidentId={i.id}
              current={i.cert_in_applicable}
              notes={i.cert_in_assessment_notes}
            />
          ) : (
            <p className="text-sm" data-testid="certin-state">
              {i.cert_in_applicable === null
                ? 'Not assessed yet.'
                : i.cert_in_applicable
                  ? 'Recorded: it applies.'
                  : 'Recorded: it does not apply.'}
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Tasks</CardTitle>
        </CardHeader>
        <CardContent>
          {i.tasks.length === 0 ? (
            <EmptyState title="No tasks" />
          ) : (
            <ul className="grid gap-1 text-sm" data-testid="incident-tasks">
              {i.tasks.map((t) => (
                <li key={t.id}>
                  {t.title} · {t.status.toLowerCase().replace('_', ' ')}
                  {t.due_at ? ` · due ${formatDateTime(t.due_at)}` : ''}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Notices and reports</CardTitle>
          <CardDescription>
            Delivery to the Board or anyone else happens outside this platform. Record it here with
            the proof you received.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {notices.data ? (
            <NotificationsPanel
              incidentId={i.id}
              notifications={notices.data.data}
              mayWrite={mayUpdate}
              mayApprove={mayApprove}
              closed={closed}
            />
          ) : (
            <Alert variant="info">You cannot see the notices of this incident.</Alert>
          )}
        </CardContent>
      </Card>

      {mayApprove && !closed && !ruledOut ? (
        <Card>
          <CardHeader>
            <CardTitle>Record a Board extension</CardTitle>
            <CardDescription>
              Only when the Board has granted more time. Its reference and a reason are required,
              and the change is audited.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ExtensionForm incidentId={i.id} />
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
