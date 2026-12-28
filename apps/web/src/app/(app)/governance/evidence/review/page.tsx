import type { Schemas } from '@dpdp/shared-types';
import {
  Alert,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
} from '@dpdp/ui';
import type { Metadata } from 'next';
import { EvidenceStatusBadge, ScanBadge } from '@/components/governance/badges';
import { getT } from '@/i18n/server';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/format';
import {
  EVIDENCE_TYPE_LABEL_KEY,
  SCAN_MEANING_LABEL_KEY,
  labelOf,
  memberLabels,
} from '@/lib/governance';
import { SecondApproverHint } from '@/components/second-approver-hint';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { ReviewForm } from './review-form';
import { failPage } from '@/lib/page-status';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('governance.meta.evidenceReview') };
}

export default async function EvidenceReviewPage() {
  const { me, membership } = await requireWorkspace();
  const t = await getT();
  const [submitted, inReview, names] = await Promise.all([
    api<Schemas['EvidencePage']>('GET', '/api/v1/evidence?status=SUBMITTED&limit=100'),
    api<Schemas['EvidencePage']>('GET', '/api/v1/evidence?status=IN_REVIEW&limit=100'),
    memberLabels(),
  ]);
  if (!submitted.data) failPage(submitted);
  const queue = [...submitted.data.data, ...(inReview.data?.data ?? [])];
  const mayReview = roleMay(membership.role, 'approve', 'evidence');
  const more = Boolean(submitted.data.next_cursor || inReview.data?.next_cursor);

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('governance.tabs.evidenceReview')}</h1>
        <p className="text-sm text-muted-foreground">{t('governance.review.intro')}</p>
      </div>

      {!mayReview ? (
        <Alert variant="info" data-testid="no-review-role">
          {t('governance.review.noRole')}
        </Alert>
      ) : null}
      <Alert variant="warning" data-testid="scanner-notice">
        {t('governance.review.scanner')}
      </Alert>
      {mayReview && queue.some((e) => e.submitted_by_id === me.user.id) ? (
        <>
          <Alert variant="info" data-testid="own-evidence-notice">
            {t('governance.review.ownNotice')}
          </Alert>
          <SecondApproverHint mayInvite={roleMay(membership.role, 'manage', 'tenant_admin')} />
        </>
      ) : null}

      {queue.length === 0 ? (
        <EmptyState title={t('governance.review.empty')} />
      ) : (
        <div className="grid gap-4" data-testid="review-queue">
          {queue.map((e) => {
            const own = e.submitted_by_id === me.user.id;
            const pendingFile = e.file !== null && e.file.scan_status !== 'CLEAN';
            return (
              <Card key={e.id} data-testid={`review-${e.id}`}>
                <CardHeader>
                  <CardTitle className="flex flex-wrap items-center gap-2">
                    {e.title}
                    <EvidenceStatusBadge status={e.status} />
                    {e.file ? <ScanBadge status={e.file.scan_status} /> : null}
                  </CardTitle>
                  <CardDescription>
                    {t('governance.review.meta', {
                      type: t(EVIDENCE_TYPE_LABEL_KEY[e.evidence_type]),
                      source: e.source,
                      collected: formatDate(e.collected_at),
                      name: own
                        ? t('governance.review.you')
                        : (names.get(e.submitted_by_id) ?? t('governance.evidence.teamMember')),
                      submitted: formatDate(e.submitted_at),
                    })}
                    {e.expires_at
                      ? ` ${t('governance.review.expires', { date: formatDate(e.expires_at) })}`
                      : ''}
                  </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-3">
                  {e.scope_description ? (
                    <p className="text-sm">
                      <span className="font-medium">{t('governance.review.scope')}</span>{' '}
                      {e.scope_description}
                    </p>
                  ) : null}
                  <p className="text-sm text-muted-foreground">
                    {t.plural(
                      'governance.review.linked',
                      e.links.filter((l) => l.control_id).length,
                    )}
                  </p>
                  {e.file && pendingFile ? (
                    <p className="text-sm" data-testid="scan-meaning">
                      {labelOf(t, SCAN_MEANING_LABEL_KEY, e.file.scan_status)}
                    </p>
                  ) : null}
                  <ReviewForm
                    evidenceId={e.id}
                    blockedReason={
                      !mayReview
                        ? t('governance.review.roleCannot')
                        : own
                          ? t('governance.review.ownBlocked')
                          : null
                    }
                    approvalBlockedReason={pendingFile ? t('governance.review.notScanned') : null}
                  />
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
      {more ? (
        <p className="text-sm text-muted-foreground">{t('governance.review.first100')}</p>
      ) : null}
    </div>
  );
}
