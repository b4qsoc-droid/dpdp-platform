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
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.assessmentQuestionnaire') };
}

export default async function AssessmentPage() {
  const { membership } = await requireWorkspace();
  const compliance = await loadCompliance();
  const t = await getT();
  if (compliance.state !== 'ready') return null;
  const { current } = compliance;
  if (!current) {
    return (
      <EmptyState title={t('assessment.noneStarted')}>
        {t.rich('assessment.startFromOverview', {
          link: (chunks) => (
            <Link className="text-primary underline" href="/compliance">
              {chunks}
            </Link>
          ),
        })}
      </EmptyState>
    );
  }
  const detail = await api<Schemas['AssessmentDetail']>('GET', `/api/v1/assessments/${current.id}`);
  if (!detail.data) return <AccessDenied what={t('assessment.theQuestionnaire')} />;
  const assessment = detail.data;
  const mayAnswer =
    assessment.status !== 'ARCHIVED' && roleMay(membership.role, 'update', 'compliance');

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('compliance.questionnaire')}</h1>
        <p className="text-sm text-muted-foreground">
          {t('assessment.subtitle', {
            title: assessment.title,
            version: assessment.version,
            framework: assessment.catalogue.framework_code,
            catalogueVersion: assessment.catalogue.version,
          })}
        </p>
      </div>
      <Alert variant="info">{t('assessment.answersDecide')}</Alert>
      {assessment.questions.length === 0 ? (
        <EmptyState title={t('assessment.noQuestions')}>{t('assessment.allApply')}</EmptyState>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>
              {t('assessment.answeredOf', {
                answered: assessment.counts.answered,
                questions: assessment.counts.questions,
              })}
            </CardTitle>
            <CardDescription>
              {mayAnswer ? t('assessment.saveToDerive') : t('assessment.readOnly')}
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
