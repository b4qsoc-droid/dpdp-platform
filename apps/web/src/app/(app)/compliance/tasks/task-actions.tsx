'use client';

import type { Schemas } from '@dpdp/shared-types';
import { Alert, Button, Input, Select } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { describeError, send } from '@/lib/client-api';
import { TASK_STATUS_LABEL } from '@/lib/compliance-labels';

export function GenerateTasksButton({ assessmentId }: { assessmentId: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="grid gap-3">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      {notice ? (
        <Alert variant="success" data-testid="tasks-generated">
          {notice}
        </Alert>
      ) : null}
      <div>
        <Button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            setNotice(null);
            const result = await send<Schemas['GenerateTasksResponse']>(
              'POST',
              `/api/v1/assessments/${assessmentId}/tasks/generate`,
            );
            setBusy(false);
            if (!result.ok || !result.data) {
              setError(describeError(result, 'We could not create the tasks.'));
              return;
            }
            setNotice(
              `${result.data.created} task${result.data.created === 1 ? '' : 's'} created, ${result.data.existing} already existed.`,
            );
            router.refresh();
          }}
        >
          {busy ? 'Creating…' : 'Create tasks'}
        </Button>
      </div>
    </div>
  );
}

export function TaskStatusSelect({
  taskId,
  status,
}: {
  taskId: string;
  status: Schemas['TaskStatus'];
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="grid gap-1">
      <Select
        aria-label="Task status"
        value={status}
        disabled={busy}
        className="w-36"
        onChange={async (e) => {
          setBusy(true);
          setError(null);
          const result = await send('PATCH', `/api/v1/tasks/${taskId}`, { status: e.target.value });
          setBusy(false);
          if (!result.ok) setError(describeError(result, 'The change was not made.'));
          router.refresh();
        }}
      >
        {(Object.keys(TASK_STATUS_LABEL) as Array<Schemas['TaskStatus']>).map((s) => (
          <option key={s} value={s}>
            {TASK_STATUS_LABEL[s]}
          </option>
        ))}
      </Select>
      {error ? <span className="text-xs text-destructive">{error}</span> : null}
    </div>
  );
}

export function CreateTaskForm() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const due = String(form.get('due') ?? '');
    setBusy(true);
    setError(null);
    const result = await send('POST', '/api/v1/tasks', {
      title: String(form.get('title')).trim(),
      priority: String(form.get('priority')),
      ...(due ? { due_at: new Date(`${due}:00Z`).toISOString() } : {}),
    });
    setBusy(false);
    if (!result.ok) {
      setError(describeError(result, 'We could not add the task.'));
      return;
    }
    formElement.reset();
    router.refresh();
  }

  return (
    <form
      onSubmit={onSubmit}
      className="grid gap-4 sm:grid-cols-[1fr_10rem_14rem_auto] sm:items-end"
      data-testid="create-task-form"
    >
      {error ? (
        <div className="sm:col-span-4">
          <Alert variant="destructive">{error}</Alert>
        </div>
      ) : null}
      <Field id="task-title" label="Title">
        <Input id="task-title" name="title" required maxLength={200} />
      </Field>
      <Field id="task-priority" label="Priority">
        <Select id="task-priority" name="priority" defaultValue="MEDIUM">
          <option value="LOW">Low</option>
          <option value="MEDIUM">Medium</option>
          <option value="HIGH">High</option>
          <option value="CRITICAL">Critical</option>
        </Select>
      </Field>
      <Field id="task-due" label="Due (UTC, optional)">
        <Input id="task-due" name="due" type="datetime-local" />
      </Field>
      <Button type="submit" disabled={busy}>
        {busy ? 'Adding…' : 'Add task'}
      </Button>
    </form>
  );
}
