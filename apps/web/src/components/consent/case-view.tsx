import type { Schemas } from '@dpdp/shared-types';
import { Card, CardContent, CardHeader, CardTitle } from '@dpdp/ui';
import { ApiForm, type FieldDef } from '@/components/consent/api-controls';
import { formatDateTime } from '@/lib/format';
import { humanize } from '@/lib/labels';
import { getT } from '@/i18n/server';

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

type Translate = Awaited<ReturnType<typeof getT>>;

const labels = (t: Translate): Record<string, string> => ({
  verify_identity: t('privacy.shared.verifyIdentity'),
  assign: t('privacy.shared.assignAction'),
  start: t('privacy.shared.startWork'),
  approve_action: t('privacy.shared.approveAction'),
  refuse: t('privacy.shared.refuseAction'),
  respond: t('privacy.shared.sendResponse'),
  resolve: t('privacy.shared.resolveAction'),
  close: t('privacy.shared.closeAction'),
  reopen: t('privacy.shared.reopenAction'),
  escalate: t('privacy.shared.escalateAction'),
});

function fieldsFor(
  t: Translate,
  action: string,
  members: { value: string; label: string }[],
): FieldDef[] {
  switch (action) {
    case 'verify_identity':
      return [
        {
          name: 'method',
          label: t('privacy.shared.howWasIdentityChecked'),
          type: 'select',
          options: [
            { value: 'DOCUMENT_REVIEW', label: t('privacy.shared.documentReview') },
            { value: 'MANUAL_OTHER', label: t('privacy.shared.otherManualCheck') },
          ],
        },
        {
          name: 'note',
          label: t('privacy.shared.whatWasReviewed'),
          type: 'textarea',
          required: true,
          maxLength: 2000,
          hint: t('privacy.shared.documentsAreNotUploadedIn'),
        },
      ];
    case 'assign':
      return [
        members.length > 0
          ? {
              name: 'assignee_user_id',
              label: t('privacy.shared.assignTo'),
              type: 'select',
              required: true,
              options: members,
            }
          : {
              name: 'assignee_user_id',
              label: t('privacy.shared.assigneeUserId'),
              required: true,
              hint: t('privacy.shared.theMemberListIsNot'),
            },
      ];
    case 'approve_action':
    case 'resolve':
      return [
        {
          name: 'summary',
          label:
            action === 'resolve'
              ? t('privacy.shared.resolutionSummary')
              : t('privacy.shared.whatWillBeDone'),
          type: 'textarea',
          required: true,
          maxLength: action === 'resolve' ? 5000 : 2000,
        },
      ];
    case 'refuse':
      return [
        {
          name: 'reason',
          label: t('privacy.shared.reasonForRefusing'),
          type: 'textarea',
          required: true,
          minLength: 20,
          maxLength: 2000,
          hint: t('privacy.shared.atLeast20CharactersIt'),
        },
      ];
    case 'respond':
      return [
        {
          name: 'message',
          label: t('privacy.shared.responseToTheDataPrincipal'),
          type: 'textarea',
          required: true,
          maxLength: 5000,
          hint: t('privacy.shared.shownOnlyInThePrivacy'),
        },
      ];
    case 'reopen':
      return [
        {
          name: 'reason',
          label: t('privacy.shared.reasonForReopening'),
          type: 'textarea',
          required: true,
          maxLength: 2000,
        },
      ];
    case 'escalate':
      return [
        {
          name: 'reason',
          label: t('privacy.shared.reasonOptional'),
          type: 'textarea',
          maxLength: 2000,
        },
      ];
    default:
      return [];
  }
}

const confirms = (t: Translate): Record<string, string> => ({
  refuse: t('privacy.shared.refuseThisRequestTheRefusal'),
  close: t('privacy.shared.closeItOnlyReopeningWith'),
  escalate: t('privacy.shared.escalateConfirm'),
  approve_action: t('privacy.shared.approveTheActionForAn'),
});

export async function CaseActions({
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
  const t = await getT();
  const LABEL = labels(t);
  const CONFIRM = confirms(t);
  const allowed = Object.entries(OFFER[kind])
    .filter(([, from]) => from.includes(status))
    .map(([action]) => action)
    .filter((a) => a !== 'escalate' || !isEscalated)
    .filter((a) => role !== 'DEPARTMENT_OWNER' || DEPARTMENT_OWNER_ACTIONS.has(a));
  if (allowed.length === 0) {
    return (
      <p className="text-sm text-muted-foreground" data-testid="no-actions">
        {t('privacy.shared.noActionIsAvailableTo')}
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
            fields={fieldsFor(t, action, members)}
            submit={LABEL[action]!}
            variant={
              action === 'refuse' || action === 'close' || action === 'escalate'
                ? 'outline'
                : 'default'
            }
            confirm={CONFIRM[action]}
            success={t('privacy.shared.done')}
            testId={`action-${action}`}
            className="grid gap-3"
          />
        </div>
      ))}
    </div>
  );
}

export async function CaseTimeline({ events }: { events: Schemas['PrivacyCaseEvent'][] }) {
  const t = await getT();
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('privacy.shared.history')}</CardTitle>
      </CardHeader>
      <CardContent>
        {events.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('privacy.shared.noEventsYet')}</p>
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

export async function CaseCommunications({ items }: { items: Schemas['CaseCommunication'][] }) {
  const t = await getT();
  if (items.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('privacy.shared.messages')}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3">
        {items.map((c) => (
          <div key={c.id} className="rounded-md border p-3 text-sm">
            <div className="text-xs text-muted-foreground">
              {humanize(c.direction)} · {formatDateTime(c.occurred_at)} · {c.subject_line}
            </div>
            <p className="mt-1 whitespace-pre-line">
              {c.body ?? t('privacy.shared.theTextIsNotShown')}
            </p>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
