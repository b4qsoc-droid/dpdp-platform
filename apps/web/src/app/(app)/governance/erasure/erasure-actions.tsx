'use client';

import { Alert, Button, Input, Select, Textarea } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Field } from '@/components/field';
import { send } from '@/lib/client-api';
import { governanceError } from '@/lib/governance-client';

export interface EvidenceOption {
  id: string;
  label: string;
}

/**
 * The steps of one erasure task. Which buttons show follows the task's status, and whether the visitor may
 * approve; the API checks each step, the legal-hold block and the permission again.
 */
export function ErasureActions({
  id,
  status,
  requiresNotice,
  noticeSent,
  mayWrite,
  mayApprove,
  evidence,
}: {
  id: string;
  status: string;
  requiresNotice: boolean;
  noticeSent: boolean;
  mayWrite: boolean;
  mayApprove: boolean;
  evidence: EvidenceOption[];
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');

  async function post(step: string, body?: unknown) {
    setBusy(true);
    setError(null);
    const result = await send('POST', `/api/v1/erasure/${id}/${step}`, body);
    setBusy(false);
    if (!result.ok) setError(governanceError(result, 'The step was not saved.'));
    router.refresh();
  }

  if (!mayWrite) return null;
  const final = status === 'COMPLETED' || status === 'CANCELLED';
  if (final) return null;

  return (
    <div className="grid gap-3 border-t pt-3" data-testid={`erasure-actions-${id}`}>
      {error ? (
        <Alert variant="destructive" data-testid="action-error">
          {error}
        </Alert>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {status === 'BLOCKED_BY_HOLD' ? (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => post('recheck-holds')}
          >
            Check legal holds again
          </Button>
        ) : null}
        {status === 'AWAITING_ADVANCE_NOTICE' && requiresNotice && !noticeSent ? (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => post('advance-notice')}
          >
            Record that the advance notice was sent
          </Button>
        ) : null}
        {(status === 'PENDING_REVIEW' || status === 'AWAITING_ADVANCE_NOTICE') && mayApprove ? (
          <Button type="button" disabled={busy} onClick={() => post('approve')}>
            Approve
          </Button>
        ) : null}
        {status === 'APPROVED' ? (
          <Button type="button" disabled={busy} onClick={() => post('start')}>
            Start erasure
          </Button>
        ) : null}
      </div>

      {status === 'IN_PROGRESS' ? (
        <form
          className="grid gap-3 sm:grid-cols-3"
          aria-label="Complete erasure"
          onSubmit={(e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            const notes = String(form.get('notes') ?? '').trim();
            void post('complete', {
              records_deleted: Number(form.get('deleted')),
              confirmation_evidence_id: String(form.get('evidence')),
              ...(notes ? { notes } : {}),
            });
          }}
        >
          <Field id={`del-${id}`} label="Records deleted (confirmed by the system)">
            <Input id={`del-${id}`} name="deleted" type="number" min={0} required />
          </Field>
          <Field id={`ev-${id}`} label="Confirmation evidence">
            <Select id={`ev-${id}`} name="evidence" required defaultValue="">
              <option value="" disabled>
                Choose accepted evidence
              </option>
              {evidence.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field id={`notes-${id}`} label="Notes (optional)">
            <Input id={`notes-${id}`} name="notes" maxLength={1000} />
          </Field>
          <div className="sm:col-span-3">
            <Button type="submit" disabled={busy}>
              Mark complete
            </Button>
          </div>
        </form>
      ) : null}

      <div className="grid gap-2 sm:grid-cols-[1fr_auto_auto] sm:items-end">
        <Field id={`reason-${id}`} label="Reason (to cancel, fail or reopen)">
          <Textarea
            id={`reason-${id}`}
            value={reason}
            maxLength={1000}
            className="min-h-9"
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
        {status === 'IN_PROGRESS' ? (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => post('fail', { reason: reason.trim() })}
          >
            Mark failed
          </Button>
        ) : null}
        {status === 'FAILED' ? (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => post('reopen', { reason: reason.trim() })}
          >
            Reopen
          </Button>
        ) : status !== 'IN_PROGRESS' ? (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => post('cancel', { reason: reason.trim() })}
          >
            Cancel task
          </Button>
        ) : null}
      </div>
    </div>
  );
}
