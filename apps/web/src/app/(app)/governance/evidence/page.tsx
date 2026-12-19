import type { Schemas } from '@dpdp/shared-types';
import {
  Alert,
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
import { EvidenceStatusBadge, ScanBadge } from '@/components/governance/badges';
import { getT } from '@/i18n/server';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/format';
import {
  EVIDENCE_TYPE_LABEL_KEY,
  SCAN_MEANING_LABEL_KEY,
  cursorParam,
  listAll,
  memberLabels,
} from '@/lib/governance';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { DownloadButton } from './download-button';
import { EvidenceForm } from './evidence-form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('governance.meta.evidence') };
}

const PAGE = 25;

export default async function EvidencePage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string }>;
}) {
  const { membership } = await requireWorkspace();
  const t = await getT();
  const cursor = cursorParam((await searchParams).cursor);
  const evidence = await api<Schemas['EvidencePage']>(
    'GET',
    `/api/v1/evidence?limit=${PAGE}${cursor ? `&cursor=${cursor}` : ''}`,
  );
  if (!evidence.data) return <AccessDenied what={t('governance.evidence.what')} />;
  const mayCreate = roleMay(membership.role, 'create', 'evidence');
  const [controls, names] = await Promise.all([
    mayCreate && roleMay(membership.role, 'read', 'compliance')
      ? listAll<Schemas['ComplianceControl']>('/api/v1/controls')
      : Promise.resolve([]),
    memberLabels(),
  ]);
  const list = evidence.data.data;
  const hasPending = list.some((e) => e.file?.scan_status === 'PENDING');

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('governance.tabs.evidence')}</h1>
        <p className="text-sm text-muted-foreground">{t('governance.evidence.intro')}</p>
      </div>

      <Alert variant="warning" data-testid="scanner-notice">
        <p className="font-medium">{t('governance.evidence.scannerTitle')}</p>
        <p className="mt-1">
          {t.rich('governance.evidence.scannerBody', {
            strong: (chunks) => <strong>{chunks}</strong>,
          })}
        </p>
      </Alert>

      <Card>
        <CardHeader>
          <CardTitle>{t.plural('governance.evidence.onThisPage', list.length)}</CardTitle>
          {hasPending ? (
            <CardDescription>{t(SCAN_MEANING_LABEL_KEY.PENDING!)}</CardDescription>
          ) : null}
        </CardHeader>
        <CardContent>
          {list.length === 0 ? (
            <EmptyState
              title={cursor ? t('governance.evidence.noMore') : t('governance.evidence.noneYet')}
            >
              {cursor ? null : mayCreate ? t('governance.evidence.addFirst') : null}
            </EmptyState>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('governance.evidenceForm.title')}</TableHead>
                  <TableHead>{t('governance.inventory.colSource')}</TableHead>
                  <TableHead>{t('governance.evidence.colCollected')}</TableHead>
                  <TableHead>{t('governance.evidence.colExpires')}</TableHead>
                  <TableHead>{t('governance.evidence.colControls')}</TableHead>
                  <TableHead>{t('governance.inventory.colStatus')}</TableHead>
                  <TableHead>{t('governance.evidenceForm.file')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody data-testid="evidence-rows">
                {list.map((e) => (
                  <TableRow key={e.id} data-testid={`evidence-${e.id}`}>
                    <TableCell>
                      <span className="font-medium">{e.title}</span>
                      <div className="text-xs text-muted-foreground">
                        {t('governance.evidence.addedBy', {
                          type: t(EVIDENCE_TYPE_LABEL_KEY[e.evidence_type]),
                          name: names.get(e.submitted_by_id) ?? t('governance.evidence.teamMember'),
                        })}
                      </div>
                    </TableCell>
                    <TableCell>{e.source}</TableCell>
                    <TableCell>{formatDate(e.collected_at)}</TableCell>
                    <TableCell>{formatDate(e.expires_at)}</TableCell>
                    <TableCell>{e.links.filter((l) => l.control_id).length}</TableCell>
                    <TableCell>
                      <EvidenceStatusBadge status={e.status} />
                    </TableCell>
                    <TableCell>
                      {e.file ? (
                        <div className="grid gap-1">
                          <ScanBadge status={e.file.scan_status} />
                          {e.file.scan_status === 'CLEAN' ? (
                            <DownloadButton evidenceId={e.id} />
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              {t('governance.evidence.noDownload')}
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="text-muted-foreground">
                          {t('governance.evidence.noFile')}
                        </span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <nav aria-label={t('governance.pages')} className="mt-3 flex gap-4 text-sm">
            {cursor ? (
              <Link className="text-primary underline" href="/governance/evidence">
                {t('governance.firstPage')}
              </Link>
            ) : null}
            {evidence.data.next_cursor ? (
              <Link
                className="text-primary underline"
                href={`/governance/evidence?cursor=${evidence.data.next_cursor}`}
              >
                {t('governance.nextPage')}
              </Link>
            ) : null}
          </nav>
        </CardContent>
      </Card>

      {mayCreate ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('governance.evidenceForm.add')}</CardTitle>
            <CardDescription>{t('governance.evidence.addHint')}</CardDescription>
          </CardHeader>
          <CardContent>
            <EvidenceForm
              controls={controls.map((c) => ({ id: c.id, label: `${c.code}: ${c.title}` }))}
            />
          </CardContent>
        </Card>
      ) : (
        <p className="text-sm text-muted-foreground">{t('governance.evidence.readOnly')}</p>
      )}
    </div>
  );
}
