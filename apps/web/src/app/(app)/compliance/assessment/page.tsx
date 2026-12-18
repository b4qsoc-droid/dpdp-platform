import type { Schemas } from '@dpdp/shared-types';
import {
  Alert,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
} from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { AccessDenied } from '@/components/access-denied';
import { api } from '@/lib/api';
import { loadCompliance } from '@/lib/compliance';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { Questionnaire } from './questionnaire';

export const metadata: Metadata = { title: 'Assessment questionnaire' };

export default async function AssessmentPage() {
  const { membership } = await requireWorkspace();
  const compliance = await loadCompliance();
  if (compliance.state !== 'ready') return null;
  const { current } = compliance;
  if (!current) {
    return (
      <EmptyState title="No assessment started">
        <Link className="text-primary underline" href="/compliance">
          Start one from the overview
        </Link>
        .
      </EmptyState>
    );
  }
  const detail = await api<Schemas['AssessmentDetail']>('GET', `/api/v1/assessments/${current.id}`);
  if (!detail.data) return <AccessDenied what="the questionnaire" />;
  const assessment = detail.data;
  const mayAnswer =
    assessment.status !== 'ARCHIVED' && roleMay(membership.role, 'update', 'compliance');

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Questionnaire</h1>
        <p className="text-sm text-muted-foreground">
          {assessment.title} · version {assessment.version} · catalogue{' '}
          {assessment.catalogue.framework_code} {assessment.catalogue.version}
        </p>
      </div>
      <Alert variant="info">
        Your answers decide which controls apply. A question you leave unanswered keeps the controls
        that depend on it undetermined: they are never treated as not applicable.
      </Alert>
      {assessment.questions.length === 0 ? (
        <EmptyState title="This catalogue has no questions">
          Every control in it applies.
        </EmptyState>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>
              {assessment.counts.answered} of {assessment.counts.questions} answered
            </CardTitle>
            <CardDescription>
              {mayAnswer
                ? 'Save to derive the controls.'
                : 'Read-only: your role cannot change answers, or the assessment is archived.'}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Questionnaire
              assessmentId={assessment.id}
              questions={assessment.questions}
              readOnly={!mayAnswer}
            />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
