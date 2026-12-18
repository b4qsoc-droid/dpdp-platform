import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { loadCompliance } from '@/lib/compliance';
import { formatDate } from '@/lib/format';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { ArchiveButton, StartAssessmentForm } from './start-assessment';

export const metadata: Metadata = { title: 'Compliance' };

export default async function ComplianceOverview() {
  const { membership } = await requireWorkspace();
  const compliance = await loadCompliance();
  // The layout already handled "no catalogue" and "denied".
  if (compliance.state !== 'ready') return null;
  const { current, catalogues } = compliance;
  const mayStart = roleMay(membership.role, 'create', 'compliance');
  const mayArchive = roleMay(membership.role, 'approve', 'compliance');
  const open = current && current.status !== 'ARCHIVED';

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Compliance</h1>
        <p className="text-sm text-muted-foreground">
          Answer the questionnaire, work through the controls it produces and track readiness. The
          score is a readiness score, not a legal opinion.
        </p>
      </div>

      {current ? (
        <Card>
          <CardHeader>
            <CardDescription>
              {open ? 'Current assessment' : 'Latest assessment (archived)'}
            </CardDescription>
            <CardTitle data-testid="assessment-title">
              {current.title} · version {current.version}
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 text-sm">
            <p className="flex flex-wrap items-center gap-2">
              <Badge variant="secondary" data-testid="assessment-status">
                {current.status.replace('_', ' ').toLowerCase()}
              </Badge>
              <span>
                Catalogue {current.catalogue.framework_code} version {current.catalogue.version}
                {current.catalogue.effective_at
                  ? `, effective ${formatDate(current.catalogue.effective_at)}`
                  : ''}
              </span>
            </p>
            <p data-testid="assessment-counts">
              {current.counts.answered} of {current.counts.questions} questions answered ·{' '}
              {current.counts.controls} controls · {current.counts.undetermined_controls} not yet
              determined
            </p>
            <p className="text-muted-foreground">
              Source note: {current.catalogue.legal_source_note}
            </p>
            <div className="flex flex-wrap gap-3">
              <Link className="text-primary underline" href="/compliance/assessment">
                Questionnaire
              </Link>
              <Link className="text-primary underline" href="/compliance/controls">
                Controls
              </Link>
              <Link className="text-primary underline" href="/compliance/readiness">
                Readiness
              </Link>
            </div>
            {open && mayArchive ? <ArchiveButton assessmentId={current.id} /> : null}
          </CardContent>
        </Card>
      ) : null}

      {!open ? (
        <Card>
          <CardHeader>
            <CardTitle>Start an assessment</CardTitle>
            <CardDescription>
              The assessment is pinned to the catalogue version you choose, so its controls and its
              readiness figures never change under you.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {catalogues.length === 0 ? (
              <Alert variant="warning">
                No approved catalogue is available to start a new assessment. Existing assessments
                stay readable.
              </Alert>
            ) : mayStart ? (
              <StartAssessmentForm
                catalogues={catalogues.map((c) => ({
                  id: c.id,
                  label: `${c.framework_code} version ${c.version}`,
                }))}
              />
            ) : (
              <p className="text-sm text-muted-foreground" data-testid="no-start-note">
                Only a privacy officer or client admin can start an assessment.
              </p>
            )}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
