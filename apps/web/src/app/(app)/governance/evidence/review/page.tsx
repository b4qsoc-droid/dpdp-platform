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
import { AccessDenied } from '@/components/access-denied';
import { EvidenceStatusBadge, ScanBadge } from '@/components/governance/badges';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { EVIDENCE_TYPE_LABEL, SCAN_MEANING, memberLabels } from '@/lib/governance';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { ReviewForm } from './review-form';

export const metadata: Metadata = { title: 'Evidence review' };

export default async function EvidenceReviewPage() {
  const { me, membership } = await requireWorkspace();
  const [submitted, inReview, names] = await Promise.all([
    api<Schemas['EvidencePage']>('GET', '/api/v1/evidence?status=SUBMITTED&limit=100'),
    api<Schemas['EvidencePage']>('GET', '/api/v1/evidence?status=IN_REVIEW&limit=100'),
    memberLabels(),
  ]);
  if (!submitted.data) return <AccessDenied what="the evidence review queue" />;
  const queue = [...submitted.data.data, ...(inReview.data?.data ?? [])];
  const mayReview = roleMay(membership.role, 'approve', 'evidence');
  const more = Boolean(submitted.data.next_cursor || inReview.data?.next_cursor);

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Evidence review</h1>
        <p className="text-sm text-muted-foreground">
          Evidence waiting for a decision. Approved evidence counts toward its controls until the
          date you set; rejected evidence never counts.
        </p>
      </div>

      {!mayReview ? (
        <Alert variant="info" data-testid="no-review-role">
          Your role can see this queue but cannot approve or reject evidence. Only a privacy officer
          or client admin can.
        </Alert>
      ) : null}
      <Alert variant="warning" data-testid="scanner-notice">
        An uploaded file stays pending scan until the malware scanner has checked it, and cannot be
        approved before then. If no scanner is running in this environment, it stays pending. You
        can still reject it. Evidence without a file can be approved now.
      </Alert>
      <Alert variant="info">
        You cannot review evidence that you added yourself. Another reviewer has to decide on it.
      </Alert>

      {queue.length === 0 ? (
        <EmptyState title="Nothing is waiting for review" />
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
                    {EVIDENCE_TYPE_LABEL[e.evidence_type]} from {e.source}, collected{' '}
                    {formatDate(e.collected_at)}, added by{' '}
                    {own ? 'you' : (names.get(e.submitted_by_id) ?? 'a team member')} on{' '}
                    {formatDate(e.submitted_at)}.
                    {e.expires_at ? ` Source expires ${formatDate(e.expires_at)}.` : ''}
                  </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-3">
                  {e.scope_description ? (
                    <p className="text-sm">
                      <span className="font-medium">Scope:</span> {e.scope_description}
                    </p>
                  ) : null}
                  <p className="text-sm text-muted-foreground">
                    Linked to {e.links.filter((l) => l.control_id).length} control
                    {e.links.filter((l) => l.control_id).length === 1 ? '' : 's'}.
                  </p>
                  {e.file && pendingFile ? (
                    <p className="text-sm" data-testid="scan-meaning">
                      {SCAN_MEANING[e.file.scan_status]}
                    </p>
                  ) : null}
                  <ReviewForm
                    evidenceId={e.id}
                    blockedReason={
                      !mayReview
                        ? 'Your role cannot review evidence.'
                        : own
                          ? 'You added this evidence, so another reviewer has to decide on it.'
                          : null
                    }
                    approvalBlockedReason={
                      pendingFile
                        ? 'The file has not passed a malware scan, so it cannot be approved yet.'
                        : null
                    }
                  />
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
      {more ? (
        <p className="text-sm text-muted-foreground">
          Only the first 100 items of each state are shown.
        </p>
      ) : null}
    </div>
  );
}
