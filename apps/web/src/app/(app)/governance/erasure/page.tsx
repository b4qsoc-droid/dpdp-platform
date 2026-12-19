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
import { AccessDenied } from '@/components/access-denied';
import { getT } from '@/i18n/server';
import { api } from '@/lib/api';
import { formatDate, formatDateTime } from '@/lib/format';
import { ERASURE_SOURCE_LABEL_KEY, labelOf, listAll } from '@/lib/governance';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { CreateErasureForm } from './create-form';
import { ErasureActions } from './erasure-actions';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('governance.meta.erasure') };
}

const STATUS_LABEL_KEY: Record<string, string> = {
  PENDING_REVIEW: 'governance.erasure.status.PENDING_REVIEW',
  BLOCKED_BY_HOLD: 'governance.erasure.status.BLOCKED_BY_HOLD',
  AWAITING_ADVANCE_NOTICE: 'governance.erasure.status.AWAITING_ADVANCE_NOTICE',
  APPROVED: 'governance.erasure.status.APPROVED',
  IN_PROGRESS: 'governance.erasure.status.IN_PROGRESS',
  COMPLETED: 'governance.erasure.status.COMPLETED',
  FAILED: 'governance.erasure.status.FAILED',
  CANCELLED: 'governance.erasure.status.CANCELLED',
};

export default async function ErasurePage() {
  const { membership } = await requireWorkspace();
  const t = await getT();
  const tasks = await api<Schemas['ErasurePage']>('GET', '/api/v1/erasure?limit=100');
  if (!tasks.data) return <AccessDenied what={t('governance.erasure.theTasks')} />;
  const mayWrite = roleMay(membership.role, 'update', 'retention');
  const mayApprove = roleMay(membership.role, 'approve', 'retention');
  const [rules, accepted] = mayWrite
    ? await Promise.all([
        listAll<Schemas['RetentionRule']>('/api/v1/retention'),
        listAll<Schemas['Evidence']>('/api/v1/evidence?status=ACCEPTED'),
      ])
    : [[], []];

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('governance.erasure.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('governance.erasure.intro')}</p>
      </div>

      {mayWrite ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('governance.erasure.newTask')}</CardTitle>
          </CardHeader>
          <CardContent>
            <CreateErasureForm rules={rules.map((r) => ({ id: r.id, label: r.name }))} />
          </CardContent>
        </Card>
      ) : null}

      {tasks.data.data.length === 0 ? (
        <EmptyState title={t('governance.erasure.emptyTitle')}>
          {t('governance.erasure.emptyBody')}
        </EmptyState>
      ) : (
        <div className="grid gap-4" data-testid="erasure-list">
          {tasks.data.data.map((task) => (
            <Card key={task.id} data-testid={`erasure-${task.id}`}>
              <CardHeader>
                <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                  {task.scope_description}
                  <Badge variant={task.status === 'COMPLETED' ? 'success' : 'secondary'}>
                    {labelOf(t, STATUS_LABEL_KEY, task.status)}
                  </Badge>
                </CardTitle>
                <CardDescription>
                  {task.due_at
                    ? t('governance.erasure.sourceDue', {
                        source: labelOf(t, ERASURE_SOURCE_LABEL_KEY, task.source),
                        date: formatDate(task.due_at),
                      })
                    : labelOf(t, ERASURE_SOURCE_LABEL_KEY, task.source)}
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3 text-sm">
                {task.status === 'BLOCKED_BY_HOLD' ? (
                  <Alert variant="warning" data-testid="blocked-by-hold">
                    {t('governance.erasure.blocked')}
                  </Alert>
                ) : null}
                {task.requires_advance_notice ? (
                  <p>
                    {task.advance_notice_sent_at
                      ? task.earliest_execution_at
                        ? t('governance.erasure.noticeSentEarliest', {
                            at: formatDateTime(task.advance_notice_sent_at),
                            earliest: formatDateTime(task.earliest_execution_at),
                          })
                        : t('governance.erasure.noticeSent', {
                            at: formatDateTime(task.advance_notice_sent_at),
                          })
                      : t('governance.erasure.noticeNone')}
                  </p>
                ) : null}
                {task.executed_at ? (
                  <p>
                    {t('governance.erasure.executed', { at: formatDateTime(task.executed_at) })}
                  </p>
                ) : null}
                <ErasureActions
                  id={task.id}
                  status={task.status}
                  requiresNotice={task.requires_advance_notice}
                  noticeSent={task.advance_notice_sent_at !== null}
                  mayWrite={mayWrite}
                  mayApprove={mayApprove}
                  evidence={accepted.map((e) => ({ id: e.id, label: e.title }))}
                />
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
