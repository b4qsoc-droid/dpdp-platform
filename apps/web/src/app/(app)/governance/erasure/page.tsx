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
import { api } from '@/lib/api';
import { formatDate, formatDateTime } from '@/lib/format';
import { ERASURE_SOURCE_LABEL, listAll } from '@/lib/governance';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { CreateErasureForm } from './create-form';
import { ErasureActions } from './erasure-actions';

export const metadata: Metadata = { title: 'Erasure' };

const STATUS_LABEL: Record<string, string> = {
  PENDING_REVIEW: 'Pending review',
  BLOCKED_BY_HOLD: 'Blocked by a legal hold',
  AWAITING_ADVANCE_NOTICE: 'Awaiting advance notice',
  APPROVED: 'Approved',
  IN_PROGRESS: 'In progress',
  COMPLETED: 'Completed',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled',
};

export default async function ErasurePage() {
  const { membership } = await requireWorkspace();
  const tasks = await api<Schemas['ErasurePage']>('GET', '/api/v1/erasure?limit=100');
  if (!tasks.data) return <AccessDenied what="erasure tasks" />;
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
        <h1 className="text-2xl font-semibold">Erasure</h1>
        <p className="text-sm text-muted-foreground">
          Tasks to delete data that is no longer needed. The platform blocks a task while a legal
          hold covers its scope, needs an approver, and needs confirmation evidence to complete. It
          tracks the work; the deletion itself happens in your systems.
        </p>
      </div>

      {mayWrite ? (
        <Card>
          <CardHeader>
            <CardTitle>New erasure task</CardTitle>
          </CardHeader>
          <CardContent>
            <CreateErasureForm rules={rules.map((r) => ({ id: r.id, label: r.name }))} />
          </CardContent>
        </Card>
      ) : null}

      {tasks.data.data.length === 0 ? (
        <EmptyState title="No erasure tasks">Tasks you add appear here.</EmptyState>
      ) : (
        <div className="grid gap-4" data-testid="erasure-list">
          {tasks.data.data.map((t) => (
            <Card key={t.id} data-testid={`erasure-${t.id}`}>
              <CardHeader>
                <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                  {t.scope_description}
                  <Badge variant={t.status === 'COMPLETED' ? 'success' : 'secondary'}>
                    {STATUS_LABEL[t.status] ?? t.status}
                  </Badge>
                </CardTitle>
                <CardDescription>
                  {ERASURE_SOURCE_LABEL[t.source] ?? t.source}
                  {t.due_at ? ` · due ${formatDate(t.due_at)}` : ''}
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3 text-sm">
                {t.status === 'BLOCKED_BY_HOLD' ? (
                  <Alert variant="warning" data-testid="blocked-by-hold">
                    A legal hold covers this task, so it cannot go ahead. Release the hold on the
                    Retention page, then check holds again.
                  </Alert>
                ) : null}
                {t.requires_advance_notice ? (
                  <p>
                    Advance notice:{' '}
                    {t.advance_notice_sent_at
                      ? `sent ${formatDateTime(t.advance_notice_sent_at)}${
                          t.earliest_execution_at
                            ? `, earliest execution ${formatDateTime(t.earliest_execution_at)}`
                            : ''
                        }`
                      : 'not recorded yet'}
                    .
                  </p>
                ) : null}
                {t.executed_at ? <p>Executed {formatDateTime(t.executed_at)}.</p> : null}
                <ErasureActions
                  id={t.id}
                  status={t.status}
                  requiresNotice={t.requires_advance_notice}
                  noticeSent={t.advance_notice_sent_at !== null}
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
