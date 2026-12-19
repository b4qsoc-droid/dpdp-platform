import type { Schemas } from '@dpdp/shared-types';
import { Card, CardContent, CardHeader, CardTitle } from '@dpdp/ui';
import { ApiForm, type FieldDef } from '@/components/consent/api-controls';
import { formatDateTime } from '@/lib/format';
import { humanize } from '@/lib/labels';

export type CaseKind = 'privacy-requests' | 'grievances';

/**
 * Which actions the screen OFFERS in each status. This mirrors the guarded state machine in
 * @dpdp/privacy (case-machine.ts) and is only a convenience: the API re-checks every transition
 * and answers 409 `invalid_transition` for anything else.
 */
const OFFER: Record<CaseKind, Record<string, readonly string[]>> = {
  'privacy-requests': {
    verify_identity: ['IDENTITY_PENDING'],
    assign: ['VERIFIED', 'ASSIGNED', 'IN_PROGRESS'],
    start: ['ASSIGNED'],
    approve_action: ['IN_PROGRESS'],
    refuse: ['IN_PROGRESS'],
    respond: ['ACTION_APPROVED', 'REFUSED'],
    close: ['RESPONDED'],
    reopen: ['CLOSED'],
    escalate: [
      'RECEIVED',
      'IDENTITY_PENDING',
      'VERIFIED',
      'ASSIGNED',
      'IN_PROGRESS',
      'ACTION_APPROVED',
      'REFUSED',
      'RESPONDED',
    ],
  },
  grievances: {
    assign: ['RECEIVED', 'ASSIGNED', 'IN_PROGRESS'],
    start: ['ASSIGNED'],
    resolve: ['IN_PROGRESS'],
    close: ['RESOLVED'],
    reopen: ['CLOSED'],
    escalate: ['RECEIVED', 'ASSIGNED', 'IN_PROGRESS', 'RESOLVED'],
  },
};

/** A department owner may only start, approve and escalate requests assigned to them. */
const DEPARTMENT_OWNER_ACTIONS = new Set(['start', 'approve_action', 'escalate']);

const LABEL: Record<string, string> = {
  verify_identity: 'Verify identity',
  assign: 'Assign',
  start: 'Start work',
  approve_action: 'Approve action',
  refuse: 'Refuse',
  respond: 'Send response',
  resolve: 'Resolve',
  close: 'Close',
  reopen: 'Reopen',
  escalate: 'Escalate',
};

function fieldsFor(action: string, members: { value: string; label: string }[]): FieldDef[] {
  switch (action) {
    case 'verify_identity':
      return [
        {
          name: 'method',
          label: 'How was identity checked?',
          type: 'select',
          options: [
            { value: 'DOCUMENT_REVIEW', label: 'Document review' },
            { value: 'MANUAL_OTHER', label: 'Other manual check' },
          ],
        },
        {
          name: 'note',
          label: 'What was reviewed',
          type: 'textarea',
          required: true,
          maxLength: 2000,
          hint: 'Documents are not uploaded in Phase 1. Describe what you checked, without copying ID numbers.',
        },
      ];
    case 'assign':
      return [
        members.length > 0
          ? {
              name: 'assignee_user_id',
              label: 'Assign to',
              type: 'select',
              required: true,
              options: members,
            }
          : {
              name: 'assignee_user_id',
              label: 'Assignee user id',
              required: true,
              hint: 'The member list is not available to your role, so enter the user id.',
            },
      ];
    case 'approve_action':
    case 'resolve':
      return [
        {
          name: 'summary',
          label: action === 'resolve' ? 'Resolution summary' : 'What will be done',
          type: 'textarea',
          required: true,
          maxLength: action === 'resolve' ? 5000 : 2000,
        },
      ];
    case 'refuse':
      return [
        {
          name: 'reason',
          label: 'Reason for refusing',
          type: 'textarea',
          required: true,
          minLength: 20,
          maxLength: 2000,
          hint: 'At least 20 characters. It is recorded in the history.',
        },
      ];
    case 'respond':
      return [
        {
          name: 'message',
          label: 'Response to the Data Principal',
          type: 'textarea',
          required: true,
          maxLength: 5000,
          hint: 'Shown only in the privacy centre after they verify. The email says only that an update exists.',
        },
      ];
    case 'reopen':
      return [
        {
          name: 'reason',
          label: 'Reason for reopening',
          type: 'textarea',
          required: true,
          maxLength: 2000,
        },
      ];
    case 'escalate':
      return [{ name: 'reason', label: 'Reason (optional)', type: 'textarea', maxLength: 2000 }];
    default:
      return [];
  }
}

const CONFIRM: Record<string, string> = {
  refuse: 'Refuse this request? The refusal and reason are recorded.',
  close: 'Close it? Only reopening (with a reason) can undo this.',
  escalate: 'Escalate? This flags it as escalated and cannot be undone.',
  approve_action: 'Approve the action? For an erasure request this authorises erasure.',
};

export function CaseActions({
  kind,
  id,
  status,
  isEscalated,
  role,
  members,
}: {
  kind: CaseKind;
  id: string;
  status: string;
  isEscalated: boolean;
  role: string;
  members: { value: string; label: string }[];
}) {
  const allowed = Object.entries(OFFER[kind])
    .filter(([, from]) => from.includes(status))
    .map(([action]) => action)
    .filter((a) => a !== 'escalate' || !isEscalated)
    .filter((a) => role !== 'DEPARTMENT_OWNER' || DEPARTMENT_OWNER_ACTIONS.has(a));
  if (allowed.length === 0) {
    return (
      <p className="text-sm text-muted-foreground" data-testid="no-actions">
        No action is available to you in this status.
      </p>
    );
  }
  return (
    <div className="grid gap-4 md:grid-cols-2" data-testid="case-actions">
      {allowed.map((action) => (
        <div key={action} className="rounded-md border p-3">
          <h3 className="mb-2 text-sm font-medium">{LABEL[action]}</h3>
          <ApiForm
            method="PATCH"
            path={`/api/v1/${kind}/${id}`}
            fixed={{ action }}
            fields={fieldsFor(action, members)}
            submit={LABEL[action]!}
            variant={
              action === 'refuse' || action === 'close' || action === 'escalate'
                ? 'outline'
                : 'default'
            }
            confirm={CONFIRM[action]}
            success="Done."
            testId={`action-${action}`}
            className="grid gap-3"
          />
        </div>
      ))}
    </div>
  );
}

export function CaseTimeline({ events }: { events: Schemas['CaseEvent'][] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>History</CardTitle>
      </CardHeader>
      <CardContent>
        {events.length === 0 ? (
          <p className="text-sm text-muted-foreground">No events yet.</p>
        ) : (
          <ol className="grid gap-3" data-testid="timeline">
            {events.map((e) => (
              <li key={e.id} className="border-l-2 pl-3 text-sm">
                <div className="font-medium">
                  {humanize(e.event_type)}
                  {e.from_status && e.from_status !== e.to_status
                    ? `: ${humanize(e.from_status)} → ${humanize(e.to_status)}`
                    : `: ${humanize(e.to_status)}`}
                </div>
                <div className="text-xs text-muted-foreground">
                  {formatDateTime(e.occurred_at)} · {humanize(e.actor_type)}
                </div>
                {e.note ? <p className="mt-1 whitespace-pre-line">{e.note}</p> : null}
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}

export function CaseCommunications({ items }: { items: Schemas['CaseCommunication'][] }) {
  if (items.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Messages</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3">
        {items.map((c) => (
          <div key={c.id} className="rounded-md border p-3 text-sm">
            <div className="text-xs text-muted-foreground">
              {humanize(c.direction)} · {formatDateTime(c.occurred_at)} · {c.subject_line}
            </div>
            <p className="mt-1 whitespace-pre-line">
              {c.body ?? 'The text is not shown to your role.'}
            </p>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
