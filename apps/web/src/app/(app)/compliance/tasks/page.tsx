import type { Schemas } from '@dpdp/shared-types';
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { AccessDenied } from '@/components/access-denied';
import { TaskStatusBadge } from '@/components/compliance/badges';
import { api } from '@/lib/api';
import { loadCompliance, memberNames, TASK_STATUS_LABEL_KEY } from '@/lib/compliance';
import { formatDate } from '@/lib/format';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { CreateTaskForm, GenerateTasksButton, TaskStatusSelect } from './task-actions';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.tasks') };
}

const STATUSES = Object.keys(TASK_STATUS_LABEL_KEY) as Array<Schemas['TaskStatus']>;

export default async function TasksPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const { membership } = await requireWorkspace();
  const compliance = await loadCompliance();
  const t = await getT();
  if (compliance.state !== 'ready') return null;
  const { status } = await searchParams;
  const filter = STATUSES.find((s) => s === status);
  const [tasks, names] = await Promise.all([
    api<Schemas['ComplianceTaskPage']>(
      'GET',
      `/api/v1/tasks?limit=100${filter ? `&status=${filter}` : ''}`,
    ),
    memberNames(),
  ]);
  if (!tasks.data) return <AccessDenied what={t('tasks.theTasks')} />;
  const list = tasks.data.data;
  const mayWrite = roleMay(membership.role, 'update', 'compliance');
  const mayGenerate =
    mayWrite &&
    membership.role !== 'DEPARTMENT_OWNER' &&
    compliance.current !== null &&
    compliance.current.status !== 'ARCHIVED';

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('compliance.tabs.tasks')}</h1>
        <p className="text-sm text-muted-foreground">{t('tasks.intro')}</p>
      </div>

      {mayGenerate ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('tasks.generateTitle')}</CardTitle>
            <CardDescription>{t('tasks.generateHint')}</CardDescription>
          </CardHeader>
          <CardContent>
            <GenerateTasksButton assessmentId={compliance.current!.id} />
          </CardContent>
        </Card>
      ) : null}

      <div className="flex flex-wrap gap-2 text-sm" aria-label={t('controls.filterByStatus')}>
        <Link href="/compliance/tasks">
          <Badge variant={filter ? 'outline' : 'default'}>{t('controls.all')}</Badge>
        </Link>
        {STATUSES.map((s) => (
          <Link key={s} href={`/compliance/tasks?status=${s}`}>
            <Badge variant={filter === s ? 'default' : 'outline'}>
              {t(TASK_STATUS_LABEL_KEY[s])}
            </Badge>
          </Link>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>
            {t.plural('tasks.count', list.length)}
            {tasks.data.next_cursor ? ` ${t('common.first100')}` : ''}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {list.length === 0 ? (
            <EmptyState title={filter ? t('tasks.noneWithStatus') : t('tasks.noneYet')}>
              {filter ? null : t('tasks.noneYetHint')}
            </EmptyState>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('tasks.col.task')}</TableHead>
                  <TableHead>{t('tasks.col.priority')}</TableHead>
                  <TableHead>{t('tasks.col.assignee')}</TableHead>
                  <TableHead>{t('controls.col.due')}</TableHead>
                  <TableHead>{t('controls.col.status')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody data-testid="task-rows">
                {list.map((task) => (
                  <TableRow key={task.id}>
                    <TableCell>
                      {task.control_id ? (
                        <Link
                          className="font-medium text-primary underline"
                          href={`/compliance/controls/${task.control_id}`}
                        >
                          {task.title}
                        </Link>
                      ) : (
                        <span className="font-medium">{task.title}</span>
                      )}
                      {task.reopen_count > 0 ? (
                        <div className="text-xs text-muted-foreground">
                          {t.plural('tasks.reopened', task.reopen_count)}
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell>{t(`labels.priority.${task.priority}`)}</TableCell>
                    <TableCell>
                      {task.assignee_user_id
                        ? (names.get(task.assignee_user_id) ?? t('common.aTeamMember'))
                        : t('common.unassigned')}
                    </TableCell>
                    <TableCell>{formatDate(task.due_at)}</TableCell>
                    <TableCell>
                      {mayWrite ? (
                        <TaskStatusSelect taskId={task.id} status={task.status} />
                      ) : (
                        <TaskStatusBadge status={task.status} />
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {mayWrite ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('tasks.addTitle')}</CardTitle>
            <CardDescription>{t('tasks.addHint')}</CardDescription>
          </CardHeader>
          <CardContent>
            <CreateTaskForm />
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
