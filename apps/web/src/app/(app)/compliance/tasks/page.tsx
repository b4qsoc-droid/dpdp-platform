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
import { loadCompliance, memberNames, TASK_STATUS_LABEL } from '@/lib/compliance';
import { formatDate } from '@/lib/format';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { CreateTaskForm, GenerateTasksButton, TaskStatusSelect } from './task-actions';

export const metadata: Metadata = { title: 'Tasks' };

const STATUSES = Object.keys(TASK_STATUS_LABEL) as Array<Schemas['TaskStatus']>;

export default async function TasksPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const { membership } = await requireWorkspace();
  const compliance = await loadCompliance();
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
  if (!tasks.data) return <AccessDenied what="the tasks" />;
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
        <h1 className="text-2xl font-semibold">Tasks</h1>
        <p className="text-sm text-muted-foreground">
          One task per applicable control that is not yet verified. Finishing a task does not verify
          its control: only reviewed evidence does.
        </p>
      </div>

      {mayGenerate ? (
        <Card>
          <CardHeader>
            <CardTitle>Create tasks from the controls</CardTitle>
            <CardDescription>
              Safe to repeat: a control that already has a task never gets a second one.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <GenerateTasksButton assessmentId={compliance.current!.id} />
          </CardContent>
        </Card>
      ) : null}

      <div className="flex flex-wrap gap-2 text-sm" aria-label="Filter by status">
        <Link href="/compliance/tasks">
          <Badge variant={filter ? 'outline' : 'default'}>All</Badge>
        </Link>
        {STATUSES.map((s) => (
          <Link key={s} href={`/compliance/tasks?status=${s}`}>
            <Badge variant={filter === s ? 'default' : 'outline'}>{TASK_STATUS_LABEL[s]}</Badge>
          </Link>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>
            {list.length} task{list.length === 1 ? '' : 's'}
            {tasks.data.next_cursor ? ' (first 100 shown)' : ''}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {list.length === 0 ? (
            <EmptyState title={filter ? 'No tasks with this status' : 'No tasks yet'}>
              {filter ? null : 'Create them from the controls, or add one by hand below.'}
            </EmptyState>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Task</TableHead>
                  <TableHead>Priority</TableHead>
                  <TableHead>Assignee</TableHead>
                  <TableHead>Due</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody data-testid="task-rows">
                {list.map((t) => (
                  <TableRow key={t.id}>
                    <TableCell>
                      {t.control_id ? (
                        <Link
                          className="font-medium text-primary underline"
                          href={`/compliance/controls/${t.control_id}`}
                        >
                          {t.title}
                        </Link>
                      ) : (
                        <span className="font-medium">{t.title}</span>
                      )}
                      {t.reopen_count > 0 ? (
                        <div className="text-xs text-muted-foreground">
                          Reopened {t.reopen_count} time{t.reopen_count === 1 ? '' : 's'}
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell>{t.priority.toLowerCase()}</TableCell>
                    <TableCell>
                      {t.assignee_user_id
                        ? (names.get(t.assignee_user_id) ?? 'A team member')
                        : 'Unassigned'}
                    </TableCell>
                    <TableCell>{formatDate(t.due_at)}</TableCell>
                    <TableCell>
                      {mayWrite ? (
                        <TaskStatusSelect taskId={t.id} status={t.status} />
                      ) : (
                        <TaskStatusBadge status={t.status} />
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
            <CardTitle>Add a task</CardTitle>
            <CardDescription>For work that is not tied to one control.</CardDescription>
          </CardHeader>
          <CardContent>
            <CreateTaskForm />
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
