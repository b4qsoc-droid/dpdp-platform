import type { Schemas } from '@dpdp/shared-types';
import type { WebTranslator } from '@/i18n/config';
import { formatDateTime } from '@/lib/format';
import { AUDIENCE_LABEL_KEY, NOTIFICATION_KIND_LABEL_KEY, labelOf } from '@/lib/governance-labels';

type Action = Schemas['IncidentAction'];
type Notice = Schemas['IncidentNotification'];

interface Entry {
  id: string;
  at: string;
  text: string;
  by: string | null;
  detail?: string;
}

/**
 * A read-only timeline of one incident: the recorded actions, and the notices that were approved or sent
 * (a notice has a time only from approval). Built from the incident's own API responses; it adds nothing.
 */
export function ActionsLog({
  t,
  actions,
  notices,
  names,
}: {
  t: WebTranslator;
  actions: Action[];
  notices: Notice[];
  names: Map<string, string>;
}) {
  const who = (id: string | null) =>
    id
      ? t('governance.breach.log.by', { name: names.get(id) ?? t('governance.breach.log.actor') })
      : null;
  const typeLabel = (type: string) =>
    t.has(`governance.breach.log.type.${type}`) ? t(`governance.breach.log.type.${type}`) : type;
  const entries: Entry[] = [];
  for (const a of actions) {
    entries.push({
      id: `action-${a.id}`,
      at: a.occurred_at,
      text: t('governance.breach.log.line', {
        type: typeLabel(a.action_type),
        description: a.description,
      }),
      by: who(a.actor_id),
    });
  }
  for (const n of notices) {
    const values = {
      kind: labelOf(t, NOTIFICATION_KIND_LABEL_KEY, n.kind),
      audience: labelOf(t, AUDIENCE_LABEL_KEY, n.audience),
    };
    if (n.approved_at) {
      entries.push({
        id: `approved-${n.id}`,
        at: n.approved_at,
        text: t('governance.breach.log.noticeApproved', values),
        by: who(n.approved_by_id),
      });
    }
    if (n.status === 'SENT' && n.sent_at) {
      entries.push({
        id: `sent-${n.id}`,
        at: n.sent_at,
        text: t('governance.breach.log.noticeSent', values),
        by: who(n.sent_by_id),
        detail: t('governance.breach.log.proof', {
          proof: n.delivery_reference ?? t('governance.breach.notices.evidenceItem'),
        }),
      });
    }
  }
  entries.sort((x, y) => x.at.localeCompare(y.at) || x.id.localeCompare(y.id));

  if (entries.length === 0) {
    return <p className="text-sm text-muted-foreground">{t('governance.breach.log.empty')}</p>;
  }
  return (
    <ol className="grid gap-2 text-sm" data-testid="actions-log">
      {entries.map((e) => (
        <li key={e.id} className="grid gap-0.5 border-l-2 pl-3" data-testid="actions-log-entry">
          <span className="text-xs text-muted-foreground">
            {formatDateTime(e.at)}
            {e.by ? ` · ${e.by}` : ''}
          </span>
          <span>{e.text}</span>
          {e.detail ? <span className="text-xs text-muted-foreground">{e.detail}</span> : null}
        </li>
      ))}
    </ol>
  );
}
