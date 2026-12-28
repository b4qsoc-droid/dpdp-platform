import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { loadCompliance } from '@/lib/compliance';
import { formatDate } from '@/lib/format';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { ArchiveButton, StartAssessmentForm } from './start-assessment';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.compliance') };
}

export default async function ComplianceOverview() {
  const { membership } = await requireWorkspace();
  const compliance = await loadCompliance();
  // The layout already handled "no catalogue" and "denied".
  if (compliance.state !== 'ready') return null;
  const { current, catalogues } = compliance;
  const mayStart = roleMay(membership.role, 'create', 'compliance');
  const mayArchive = roleMay(membership.role, 'approve', 'compliance');
  const open = current && current.status !== 'ARCHIVED';
  const t = await getT();

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('nav.compliance')}</h1>
        <p className="text-sm text-muted-foreground">{t('compliance.intro')}</p>
      </div>

      {current ? (
        <Card>
          <CardHeader>
            <CardDescription>
              {open ? t('compliance.currentAssessment') : t('compliance.latestArchived')}
            </CardDescription>
            <CardTitle data-testid="assessment-title">
              {t('compliance.assessmentTitle', { title: current.title, version: current.version })}
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 text-sm">
            <p className="flex flex-wrap items-center gap-2">
              <Badge variant="secondary" data-testid="assessment-status">
                {t(`labels.assessmentStatus.${current.status}`)}
              </Badge>
              <span>
                {current.catalogue.effective_at
                  ? t('compliance.catalogueEffective', {
                      framework: current.catalogue.framework_code,
                      version: current.catalogue.version,
                      date: formatDate(current.catalogue.effective_at),
                    })
                  : t('compliance.catalogue', {
                      framework: current.catalogue.framework_code,
                      version: current.catalogue.version,
                    })}
              </span>
            </p>
            <p data-testid="assessment-counts">
              {t('compliance.counts', {
                answered: current.counts.answered,
                questions: current.counts.questions,
                controls: current.counts.controls,
                undetermined: current.counts.undetermined_controls,
              })}
            </p>
            <p className="text-muted-foreground">
              {t('compliance.sourceNote', { note: current.catalogue.legal_source_note })}
            </p>
            <div className="flex flex-wrap gap-3">
              <Link className="text-primary underline" href="/compliance/assessment">
                {t('compliance.questionnaire')}
              </Link>
              <Link className="text-primary underline" href="/compliance/controls">
                {t('compliance.tabs.controls')}
              </Link>
              <Link className="text-primary underline" href="/compliance/readiness">
                {t('compliance.tabs.readiness')}
              </Link>
            </div>
            {open && mayArchive ? <ArchiveButton assessmentId={current.id} /> : null}
          </CardContent>
        </Card>
      ) : null}

      {!open ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('compliance.startTitle')}</CardTitle>
            <CardDescription>{t('compliance.startHint')}</CardDescription>
          </CardHeader>
          <CardContent>
            {catalogues.length === 0 ? (
              <Alert variant="warning">{t('compliance.noCatalogueToStart')}</Alert>
            ) : mayStart ? (
              <StartAssessmentForm
                catalogues={catalogues.map((c) => ({
                  id: c.id,
                  label: t('compliance.catalogueOption', {
                    name: c.framework_name,
                    framework: c.framework_code,
                    version: c.version,
                  }),
                }))}
              />
            ) : (
              <p className="text-sm text-muted-foreground" data-testid="no-start-note">
                {t('compliance.onlyApproversStart')}
              </p>
            )}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
