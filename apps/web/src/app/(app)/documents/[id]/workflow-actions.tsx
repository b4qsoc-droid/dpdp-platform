'use client';

import type { Schemas } from '@dpdp/shared-types';
import { Alert, Button, Checkbox, Input, Label } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useT } from '@/i18n/client';
import { describeError, send, type ClientResult } from '@/lib/client-api';

type Action = 'submit' | 'return' | 'approve' | 'publish' | 'archive';

/**
 * Submit -> approve -> publish. Where the workspace has more than one client admin / privacy
 * officer, the approver must be someone other than the submitter; with exactly one, approving your
 * own submission needs an explicit confirmation and is recorded as self-approval. The API enforces
 * both; this only explains them before the click.
 */
export function WorkflowActions({
  documentId,
  version,
  meId,
  approverCount,
  mayUpdate,
  mayApprove,
  archived,
}: {
  documentId: string;
  version: Schemas['DocumentVersion'];
  meId: string;
  approverCount: number;
  mayUpdate: boolean;
  mayApprove: boolean;
  archived: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Action | null>(null);
  const [note, setNote] = useState('');
  const [confirmSelf, setConfirmSelf] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);

  const inReview =
    version.state === 'IN_REVIEW' || (!!version.submitted_at && !version.approved_at);
  const isDraft = version.state === 'DRAFT' && !version.submitted_at;
  const approvedUnpublished = version.state === 'APPROVED' && !version.published_at;
  const ownSubmission = version.submitted_by_id === meId;
  const mustDiffer = ownSubmission && approverCount > 1;
  const needsSelfConfirm = ownSubmission && approverCount <= 1;
  const uploadPending = version.kind === 'FILE' && !version.file?.upload_completed;
  const scanNotClean = version.kind === 'FILE' && version.file?.scan_status !== 'CLEAN';

  function message(action: Action, result: ClientResult<unknown>): string {
    switch (result.code) {
      case 'unfilled_placeholders':
        return t('documents.err.unfilled');
      case 'effective_date_required':
        return t('documents.err.effectiveRequired');
      case 'review_date_required':
        return t('documents.err.reviewRequired');
      case 'empty_document':
        return t('documents.err.empty');
      case 'file_not_uploaded':
        return t('documents.err.fileNotUploaded');
      case 'file_not_scanned':
        return t('documents.err.fileNotScanned');
      case 'approver_must_differ':
        return t('documents.err.approverMustDiffer');
      case 'self_approval_unconfirmed':
        return t('documents.err.selfUnconfirmed');
      case 'not_draft':
      case 'not_in_review':
      case 'not_approved':
      case 'document_archived':
        return t('documents.err.stale');
      default:
        return describeError(t, result, t(`documents.err.${action}Failed`));
    }
  }

  async function run(action: Action, body?: unknown) {
    setBusy(action);
    setError(null);
    const result = await send('POST', `/api/v1/documents/${documentId}/${action}`, body ?? {});
    setBusy(null);
    if (!result.ok) {
      setError(message(action, result));
      return;
    }
    setNote('');
    setConfirmSelf(false);
    router.refresh();
  }

  if (archived)
    return <p className="text-sm text-muted-foreground">{t('documents.archivedNote')}</p>;

  return (
    <div className="grid gap-3" data-testid="workflow-actions">
      {error ? (
        <Alert variant="destructive" data-testid="workflow-error">
          {error}
        </Alert>
      ) : null}

      {isDraft && mayUpdate ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            onClick={() => run('submit')}
            disabled={busy !== null || uploadPending}
            data-testid="submit-document"
          >
            {busy === 'submit' ? t('documents.submitting') : t('documents.submit')}
          </Button>
          <span className="text-xs text-muted-foreground">{t('documents.submitHint')}</span>
        </div>
      ) : null}

      {inReview ? (
        mayApprove ? (
          <div className="grid gap-3 rounded-md border p-3">
            {mustDiffer ? (
              <Alert variant="warning" data-testid="approver-must-differ">
                {t('documents.mustDifferNote')}
              </Alert>
            ) : null}
            {needsSelfConfirm ? (
              <div className="flex items-start gap-2 text-sm">
                <Checkbox
                  id="confirm-self"
                  checked={confirmSelf}
                  onChange={(e) => setConfirmSelf(e.target.checked)}
                  data-testid="confirm-self-approval"
                />
                <Label htmlFor="confirm-self" className="font-normal">
                  {t('documents.confirmSelf')}
                </Label>
              </div>
            ) : null}
            {scanNotClean ? (
              <p className="text-xs text-muted-foreground">{t('documents.err.fileNotScanned')}</p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button
                onClick={() =>
                  run('approve', needsSelfConfirm ? { confirm_self_approval: true } : {})
                }
                disabled={
                  busy !== null || mustDiffer || (needsSelfConfirm && !confirmSelf) || scanNotClean
                }
                data-testid="approve-document"
              >
                {busy === 'approve' ? t('documents.approving') : t('documents.approve')}
              </Button>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <div className="grid flex-1 gap-1">
                <Label htmlFor="return-note">{t('documents.returnNote')}</Label>
                <Input
                  id="return-note"
                  value={note}
                  maxLength={1000}
                  onChange={(e) => setNote(e.target.value)}
                />
              </div>
              <Button
                variant="outline"
                onClick={() => run('return', { note: note.trim() })}
                disabled={busy !== null || note.trim() === ''}
                data-testid="return-document"
              >
                {busy === 'return' ? t('documents.returning') : t('documents.return')}
              </Button>
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground" data-testid="awaiting-approval">
            {t('documents.awaitingApproval')}
          </p>
        )
      ) : null}

      {approvedUnpublished && mayApprove ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            onClick={() => run('publish')}
            disabled={busy !== null}
            data-testid="publish-document"
          >
            {busy === 'publish' ? t('documents.publishing') : t('documents.publish')}
          </Button>
          <span className="text-xs text-muted-foreground">{t('documents.publishHint')}</span>
        </div>
      ) : null}

      {mayApprove ? (
        <div className="flex flex-wrap items-center gap-2 border-t pt-3 text-sm">
          <Checkbox
            id="confirm-archive"
            checked={confirmArchive}
            onChange={(e) => setConfirmArchive(e.target.checked)}
          />
          <Label htmlFor="confirm-archive" className="font-normal">
            {t('documents.confirmArchive')}
          </Label>
          <Button
            variant="outline"
            size="sm"
            onClick={() => run('archive')}
            disabled={busy !== null || !confirmArchive}
            data-testid="archive-document"
          >
            {busy === 'archive' ? t('documents.archiving') : t('documents.archive')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
