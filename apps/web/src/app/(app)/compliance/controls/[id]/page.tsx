import type { Schemas } from '@dpdp/shared-types';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ApplicabilityBadge, StatusBadge } from '@/components/compliance/badges';
import { api } from '@/lib/api';
import { evidenceTypeLabelKey } from '@/lib/catalogue-labels';
import {
  APPLICABILITY_LABEL_KEY,
  loadCompliance,
  memberNames,
  STATUS_LABEL_KEY,
} from '@/lib/compliance';
import { formatDate, formatDateTime, historyNote } from '@/lib/format';
import { governanceReadable, roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { ControlActions } from './control-actions';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.control') };
}

export default async function ControlPage({ params }: { params: Promise<{ id: string }> }) {
  const { me, membership } = await requireWorkspace();
  const compliance = await loadCompliance();
  const t = await getT();
  if (compliance.state !== 'ready') return null;
  const { id } = await params;
  const [result, names] = await Promise.all([
    api<Schemas['ComplianceControlDetail']>('GET', `/api/v1/controls/${encodeURIComponent(id)}`),
    memberNames(),
  ]);
  if (!result.data) notFound();
  const c = result.data;
  const owner = (userId: string | null) =>
    userId ? (names.get(userId) ?? t('common.aTeamMember')) : t('common.unassigned');
  const actor = (type: string) =>
    t.has(`labels.actorType.${type}`) ? t(`labels.actorType.${type}`) : type.toLowerCase();
  const evidenceType = (type: string) => {
    const key = evidenceTypeLabelKey(type);
    return key ? t(key) : type;
  };
  const verifiedState = c.status === 'VERIFIED' || c.status === 'EXPIRED';

  return (
    <div className="grid gap-6">
      <div>
        <Link className="text-sm text-primary underline" href="/compliance/controls">
          {t('controls.back')}
        </Link>
        <h1 className="mt-1 text-2xl font-semibold" data-testid="control-heading">
          {c.code} · {c.title}
        </h1>
        <p className="flex flex-wrap items-center gap-2 pt-1 text-sm">
          <StatusBadge status={c.status} />
          <ApplicabilityBadge value={c.applicability} />
          <span className="text-muted-foreground">
            {c.is_mandatory ? t('controls.mandatory') : t('controls.optional')}
            {c.rule6_clause
              ? ` · ${t('controls.rule6Clause', { clause: c.rule6_clause })}`
              : ''} · {c.category}
          </span>
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t('controls.whatItAsks')}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 text-sm">
          <p>{c.description}</p>
          <div>
            <p className="font-medium">{t('controls.evidenceLooksFor')}</p>
            <ul className="list-disc pl-5">
              {c.evidence_criteria.map((e, i) => (
                <li key={i}>
                  {e.criterion}{' '}
                  <span className="text-muted-foreground" data-testid="evidence-type">
                    ({evidenceType(e.evidence_type)})
                  </span>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <p className="font-medium">{t('controls.requirementsCovered')}</p>
            <ul className="list-disc pl-5" data-testid="control-requirements">
              {c.requirements.map((r) => (
                <li key={r.reference}>
                  <span className="font-medium">{r.reference}</span> · {r.title}
                  <div className="text-muted-foreground">
                    {r.summary} ({r.source_citation}
                    {r.effective_at
                      ? `, ${t('controls.effective', { date: formatDate(r.effective_at) })}`
                      : ''}
                    )
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('controls.whereItStands')}</CardTitle>
          <CardDescription>
            {t.rich(
              'controls.standing',
              { n: (chunks) => <span data-testid="evidence-count">{chunks}</span> },
              {
                owner: owner(c.owner_user_id),
                due: formatDate(c.due_at),
                count: c.evidence.length,
              },
            )}
            {c.expires_at
              ? ` · ${t('controls.verifiedUntil', { date: formatDate(c.expires_at) })}`
              : ''}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 text-sm">
          {c.status === 'IN_REVIEW' && c.review_submitted_by_id ? (
            <p data-testid="review-submitted-by">
              {t('controls.submittedBy', { name: owner(c.review_submitted_by_id) })}
            </p>
          ) : null}
          {verifiedState && c.verified_by_id ? (
            <p data-testid="verified-by">
              {t('controls.verifiedBy', { name: owner(c.verified_by_id) })}
              {c.self_verified ? (
                <span data-testid="self-verified"> · {t('controls.selfVerified')}</span>
              ) : null}
            </p>
          ) : null}
          {c.gap_description ? <p>{t('controls.gap', { text: c.gap_description })}</p> : null}
          {c.na_rationale ? <p>{t('controls.naRationale', { text: c.na_rationale })}</p> : null}
          {governanceReadable(membership.role) ? (
            <p data-testid="control-evidence-link">
              {t('controls.evidenceWhere')}{' '}
              <Link className="font-medium text-primary underline" href="/governance/evidence">
                {t('controls.openEvidence')}
              </Link>
            </p>
          ) : null}
          <ControlActions
            controlId={c.id}
            status={c.status}
            applicability={c.applicability}
            allowed={c.allowed_status_changes.map((s) => ({
              value: s,
              label: t(STATUS_LABEL_KEY[s]),
            }))}
            ownerUserId={c.owner_user_id}
            dueAt={c.due_at}
            gapDescription={c.gap_description}
            members={[...names].map(([value, label]) => ({ value, label }))}
            mayUpdate={roleMay(membership.role, 'update', 'compliance')}
            mayApprove={roleMay(membership.role, 'approve', 'compliance')}
            mayAssign={membership.role !== 'DEPARTMENT_OWNER'}
            ownSubmission={c.status === 'IN_REVIEW' && c.review_submitted_by_id === me.user.id}
            approverCount={c.approver_count}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('controls.history')}</CardTitle>
          <CardDescription>{t('controls.historyHint')}</CardDescription>
        </CardHeader>
        <CardContent>
          <ol className="grid gap-2 text-sm" data-testid="control-history">
            {c.status_events.map((e) => (
              <li key={e.id} className="border-l-2 pl-3">
                <span className="font-medium">
                  {e.from_status && e.from_status !== e.to_status
                    ? `${t(STATUS_LABEL_KEY[e.from_status])} → ${t(STATUS_LABEL_KEY[e.to_status])}`
                    : t(STATUS_LABEL_KEY[e.to_status])}
                </span>
                {e.from_applicability !== e.to_applicability ? (
                  <span>
                    {' '}
                    ·{' '}
                    {t('controls.applicabilityChange', {
                      value: t(APPLICABILITY_LABEL_KEY[e.to_applicability]).toLocaleLowerCase(
                        t.locale,
                      ),
                    })}
                  </span>
                ) : null}
                <div className="text-xs text-muted-foreground">
                  {formatDateTime(e.occurred_at)} ·{' '}
                  {e.actor_type === 'USER' ? owner(e.actor_id) : actor(e.actor_type)}
                  {e.note ? ` · ${historyNote(t, e.note)}` : ''}
                </div>
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>
    </div>
  );
}
