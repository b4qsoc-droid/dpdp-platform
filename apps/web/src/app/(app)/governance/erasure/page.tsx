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
import { ProcessorForm } from './processor-form';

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
  // Processor tasks are erasure rows with a parent. A child outside this page is read one by one.
  const rows = tasks.data.data;
  const parents = rows.filter((r) => r.parent_task_id === null);
  const known = new Map(rows.map((r) => [r.id, r]));
  const missing = parents
    .flatMap((p) => p.subtasks.map((s) => s.id))
    .filter((id) => !known.has(id));
  for (const found of await Promise.all(
    missing.map((id) => api<Schemas['ErasureTask']>('GET', `/api/v1/erasure/${id}`)),
  )) {
    if (found.data) known.set(found.data.id, found.data);
  }
  const [vendors, allEvidence] = parents.some((p) => p.subtasks.length > 0 || mayWrite)
    ? await Promise.all([
        listAll<Schemas['Vendor']>('/api/v1/vendors'),
        listAll<Schemas['Evidence']>('/api/v1/evidence'),
      ])
    : [[], []];
  const vendorName = new Map(vendors.map((v) => [v.id, v.name]));
  const evidenceTitle = new Map(allEvidence.map((e) => [e.id, e.title]));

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

      {parents.length === 0 ? (
        <EmptyState title={t('governance.erasure.emptyTitle')}>
          {t('governance.erasure.emptyBody')}
        </EmptyState>
      ) : (
        <div className="grid gap-4" data-testid="erasure-list">
          {parents.map((task) => {
            const children = task.subtasks.flatMap((s) => known.get(s.id) ?? []);
            const open = children.filter((c) => c.status !== 'COMPLETED').length;
            const taken = new Set(
              children.filter((c) => c.status !== 'CANCELLED').map((c) => c.vendor_id),
            );
            return (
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
                  {task.source === 'PRIVACY_REQUEST' && task.subject_id === null ? (
                    <Alert variant="info" data-testid="no-linked-subject">
                      {t('governance.erasure.noSubject')}
                    </Alert>
                  ) : null}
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
                  <section
                    className="grid gap-2 border-t pt-3"
                    data-testid={`processors-${task.id}`}
                  >
                    <h3 className="font-medium">{t('governance.erasure.processors.title')}</h3>
                    <p className="text-muted-foreground">
                      {t('governance.erasure.processors.help')}
                    </p>
                    {children.length === 0 ? (
                      <p>{t('governance.erasure.processors.none')}</p>
                    ) : (
                      <ul className="grid gap-2">
                        {children.map((c) => (
                          <li
                            key={c.id}
                            className="grid gap-2 rounded-md border p-3"
                            data-testid={`processor-task-${c.id}`}
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-medium">
                                {(c.vendor_id && vendorName.get(c.vendor_id)) ||
                                  t('governance.erasure.processors.aProcessor')}
                              </span>
                              <Badge variant={c.status === 'COMPLETED' ? 'success' : 'secondary'}>
                                {labelOf(t, STATUS_LABEL_KEY, c.status)}
                              </Badge>
                            </div>
                            <p
                              className="text-xs text-muted-foreground"
                              data-testid="processor-evidence"
                            >
                              {c.confirmation_evidence_id
                                ? t('governance.erasure.processors.evidence', {
                                    title:
                                      evidenceTitle.get(c.confirmation_evidence_id) ??
                                      t('governance.erasure.processors.evidenceRecorded'),
                                  })
                                : t('governance.erasure.processors.noEvidence')}
                            </p>
                            <ErasureActions
                              id={c.id}
                              status={c.status}
                              requiresNotice={c.requires_advance_notice}
                              noticeSent={c.advance_notice_sent_at !== null}
                              mayWrite={mayWrite}
                              mayApprove={mayApprove}
                              evidence={accepted.map((e) => ({ id: e.id, label: e.title }))}
                            />
                          </li>
                        ))}
                      </ul>
                    )}
                    {mayWrite && task.status !== 'COMPLETED' && task.status !== 'CANCELLED' ? (
                      <ProcessorForm
                        erasureId={task.id}
                        vendors={vendors
                          .filter((v) => v.role === 'DATA_PROCESSOR' && !taken.has(v.id))
                          .map((v) => ({ id: v.id, label: v.name }))}
                      />
                    ) : null}
                  </section>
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
                    openProcessorTasks={open}
                  />
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
