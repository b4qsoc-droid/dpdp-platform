import type { Schemas } from '@dpdp/shared-types';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ApplicabilityBadge, StatusBadge } from '@/components/compliance/badges';
import { api } from '@/lib/api';
import { loadCompliance, memberNames, STATUS_LABEL } from '@/lib/compliance';
import { formatDate, formatDateTime } from '@/lib/format';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { ControlActions } from './control-actions';

export const metadata: Metadata = { title: 'Control' };

export default async function ControlPage({ params }: { params: Promise<{ id: string }> }) {
  const { membership } = await requireWorkspace();
  const compliance = await loadCompliance();
  if (compliance.state !== 'ready') return null;
  const { id } = await params;
  const [result, names] = await Promise.all([
    api<Schemas['ComplianceControlDetail']>('GET', `/api/v1/controls/${encodeURIComponent(id)}`),
    memberNames(),
  ]);
  if (!result.data) notFound();
  const c = result.data;
  const owner = (userId: string | null) =>
    userId ? (names.get(userId) ?? 'A team member') : 'Unassigned';

  return (
    <div className="grid gap-6">
      <div>
        <Link className="text-sm text-primary underline" href="/compliance/controls">
          ← All controls
        </Link>
        <h1 className="mt-1 text-2xl font-semibold" data-testid="control-heading">
          {c.code} · {c.title}
        </h1>
        <p className="flex flex-wrap items-center gap-2 pt-1 text-sm">
          <StatusBadge status={c.status} />
          <ApplicabilityBadge value={c.applicability} />
          <span className="text-muted-foreground">
            {c.is_mandatory ? 'Mandatory' : 'Optional'}
            {c.rule6_clause ? ` · Rule 6 clause (${c.rule6_clause})` : ''} · {c.category}
          </span>
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>What it asks for</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 text-sm">
          <p>{c.description}</p>
          <div>
            <p className="font-medium">Evidence a reviewer looks for</p>
            <ul className="list-disc pl-5">
              {c.evidence_criteria.map((e, i) => (
                <li key={i}>
                  {e.criterion} <span className="text-muted-foreground">({e.evidence_type})</span>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <p className="font-medium">Requirements it covers</p>
            <ul className="list-disc pl-5" data-testid="control-requirements">
              {c.requirements.map((r) => (
                <li key={r.reference}>
                  <span className="font-medium">{r.reference}</span> · {r.title}
                  <div className="text-muted-foreground">
                    {r.summary} ({r.source_citation}
                    {r.effective_at ? `, effective ${formatDate(r.effective_at)}` : ''})
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Where it stands</CardTitle>
          <CardDescription>
            Owner: {owner(c.owner_user_id)} · due {formatDate(c.due_at)} · evidence on file:{' '}
            <span data-testid="evidence-count">{c.evidence.length}</span>
            {c.expires_at ? ` · verified until ${formatDate(c.expires_at)}` : ''}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 text-sm">
          {c.gap_description ? <p>Gap: {c.gap_description}</p> : null}
          {c.na_rationale ? <p>Not-applicable rationale: {c.na_rationale}</p> : null}
          <ControlActions
            controlId={c.id}
            status={c.status}
            applicability={c.applicability}
            allowed={c.allowed_status_changes.map((s) => ({ value: s, label: STATUS_LABEL[s] }))}
            ownerUserId={c.owner_user_id}
            dueAt={c.due_at}
            gapDescription={c.gap_description}
            members={[...names].map(([value, label]) => ({ value, label }))}
            mayUpdate={roleMay(membership.role, 'update', 'compliance')}
            mayApprove={roleMay(membership.role, 'approve', 'compliance')}
            mayAssign={membership.role !== 'DEPARTMENT_OWNER'}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>History</CardTitle>
          <CardDescription>Every change, with who made it and why. Never edited.</CardDescription>
        </CardHeader>
        <CardContent>
          <ol className="grid gap-2 text-sm" data-testid="control-history">
            {c.status_events.map((e) => (
              <li key={e.id} className="border-l-2 pl-3">
                <span className="font-medium">
                  {e.from_status && e.from_status !== e.to_status
                    ? `${STATUS_LABEL[e.from_status]} → ${STATUS_LABEL[e.to_status]}`
                    : STATUS_LABEL[e.to_status]}
                </span>
                {e.from_applicability !== e.to_applicability ? (
                  <span>
                    {' '}
                    · applicability {e.to_applicability.toLowerCase().replaceAll('_', ' ')}
                  </span>
                ) : null}
                <div className="text-xs text-muted-foreground">
                  {formatDateTime(e.occurred_at)} ·{' '}
                  {e.actor_type === 'USER' ? owner(e.actor_id) : e.actor_type.toLowerCase()}
                  {e.note ? ` · ${e.note}` : ''}
                </div>
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>
    </div>
  );
}
