'use client';

import type { Schemas } from '@dpdp/shared-types';
import { Alert, Button, Checkbox, Input, Label, Select, Textarea } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';

type Question = Schemas['AssessmentQuestion'];
type Derived = Schemas['SaveAnswersResponse'];

/** What each control holds as text: '' means "not answered". */
type Draft = Record<string, string | string[]>;

function initial(questions: Question[]): Draft {
  const draft: Draft = {};
  for (const q of questions) {
    const value = q.answer?.value;
    if (q.answer_type === 'MULTI_CHOICE')
      draft[q.key] = Array.isArray(value) ? (value as string[]) : [];
    else if (value === undefined || value === null) draft[q.key] = '';
    else draft[q.key] = String(value);
  }
  return draft;
}

/** Turns the text of a control into the JSON the API expects, or null when nothing was answered. */
function toAnswer(q: Question, raw: string | string[]): unknown {
  switch (q.answer_type) {
    case 'BOOLEAN':
      return raw === 'true' ? true : raw === 'false' ? false : null;
    case 'NUMBER':
      return raw === '' ? null : Number(raw);
    case 'MULTI_CHOICE':
      return Array.isArray(raw) && raw.length > 0 ? raw : null;
    default:
      return typeof raw === 'string' && raw.trim() !== '' ? raw : null;
  }
}

export function Questionnaire({
  assessmentId,
  questions,
  readOnly,
}: {
  assessmentId: string;
  questions: Question[];
  readOnly: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const [draft, setDraft] = useState<Draft>(() => initial(questions));
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<Derived | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const answers = questions
      .map((q) => ({ question_key: q.key, answer: toAnswer(q, draft[q.key] ?? '') }))
      .filter((a) => a.answer !== null);
    setBusy(true);
    setError(null);
    setSaved(null);
    const result = await send<Derived>('PUT', `/api/v1/assessments/${assessmentId}/answers`, {
      answers,
    });
    setBusy(false);
    if (!result.ok || !result.data) {
      setError(describeError(t, result, t('assessment.saveFailed')));
      return;
    }
    setSaved(result.data);
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-6" data-testid="questionnaire">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      {saved ? (
        <Alert variant="success" data-testid="answers-saved">
          {t('assessment.saved', {
            applicable: saved.controls.applicable,
            undetermined: saved.controls.undetermined,
            proposed: saved.controls.not_applicable_proposed,
          })}
        </Alert>
      ) : null}
      {questions.map((q) => {
        const id = `q-${q.key}`;
        const value = draft[q.key] ?? '';
        const set = (next: string | string[]) => setDraft((d) => ({ ...d, [q.key]: next }));
        return (
          <fieldset key={q.key} className="grid gap-2" data-testid={`question-${q.key}`}>
            <Label htmlFor={id}>{q.text}</Label>
            {q.help_text ? <p className="text-xs text-muted-foreground">{q.help_text}</p> : null}
            {q.answer_type === 'BOOLEAN' ? (
              <Select
                id={id}
                value={String(value)}
                disabled={readOnly}
                onChange={(e) => set(e.target.value)}
              >
                <option value="">{t('assessment.notAnswered')}</option>
                <option value="true">{t('common.yes')}</option>
                <option value="false">{t('common.no')}</option>
              </Select>
            ) : q.answer_type === 'SINGLE_CHOICE' ? (
              <Select
                id={id}
                value={String(value)}
                disabled={readOnly}
                onChange={(e) => set(e.target.value)}
              >
                <option value="">{t('assessment.notAnswered')}</option>
                {(q.options ?? []).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            ) : q.answer_type === 'MULTI_CHOICE' ? (
              <div className="grid gap-1.5" id={id}>
                {(q.options ?? []).map((o) => {
                  const chosen = Array.isArray(value) && value.includes(o.value);
                  return (
                    <label key={o.value} className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={chosen}
                        disabled={readOnly}
                        onChange={(e) =>
                          set(
                            e.target.checked
                              ? [...(Array.isArray(value) ? value : []), o.value]
                              : (Array.isArray(value) ? value : []).filter((v) => v !== o.value),
                          )
                        }
                      />
                      {o.label}
                    </label>
                  );
                })}
              </div>
            ) : q.answer_type === 'NUMBER' ? (
              <Input
                id={id}
                type="number"
                value={String(value)}
                disabled={readOnly}
                onChange={(e) => set(e.target.value)}
              />
            ) : (
              <Textarea
                id={id}
                value={String(value)}
                disabled={readOnly}
                maxLength={2000}
                onChange={(e) => set(e.target.value)}
              />
            )}
          </fieldset>
        );
      })}
      {readOnly ? null : (
        <div>
          <Button type="submit" disabled={busy}>
            {busy ? t('common.saving') : t('assessment.save')}
          </Button>
        </div>
      )}
    </form>
  );
}
