import type { Schemas } from '@dpdp/shared-types';
import {
  Alert,
  Badge,
  buttonVariants,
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
import { getT } from '@/i18n/server';
import { api } from '@/lib/api';
import { memberNames } from '@/lib/compliance';
import { DOC_STATUS_LABEL_KEY, DOC_STATUS_VARIANT, SOURCE_LABEL_KEY } from '@/lib/document-labels';
import { formatDate } from '@/lib/format';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.documents') };
}

const STATUSES = Object.keys(DOC_STATUS_LABEL_KEY) as Array<Schemas['DocumentStatus']>;

export default async function DocumentsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const { membership } = await requireWorkspace();
  const t = await getT();
  const { status: rawStatus } = await searchParams;
  const status = STATUSES.find((s) => s === rawStatus);
  const query = status ? `&status=${status}` : '';
  const [result, names] = await Promise.all([
    api<Schemas['DocumentPage']>('GET', `/api/v1/documents?limit=100${query}`),
    memberNames(),
  ]);

  if (!result.data) {
    if (result.error?.code === 'entitlement_required') {
      return (
        <Alert variant="warning" data-testid="module-not-in-plan">
          {t('documents.notInPlan')}
        </Alert>
      );
    }
    if (result.status === 403 || result.status === 404)
      return <AccessDenied what={t('documents.theDocuments')} />;
    return <Alert variant="warning">{t('documents.loadFailed')}</Alert>;
  }

  const mayCreate = roleMay(membership.role, 'create', 'compliance');
  const rows = result.data.data;

  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{t('nav.documents')}</h1>
          <p className="text-sm text-muted-foreground">{t('documents.intro')}</p>
        </div>
        {mayCreate ? (
          <Link href="/documents/new" className={buttonVariants()} data-testid="new-document">
            {t('documents.new')}
          </Link>
        ) : null}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t('documents.listTitle')}</CardTitle>
          <CardDescription>{t('documents.linkNote')}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <nav aria-label={t('documents.filter')} className="flex flex-wrap gap-1 text-sm">
            <FilterLink href="/documents" active={!status} label={t('documents.allStatuses')} />
            {STATUSES.map((s) => (
              <FilterLink
                key={s}
                href={`/documents?status=${s}`}
                active={status === s}
                label={t(DOC_STATUS_LABEL_KEY[s])}
              />
            ))}
          </nav>
          {rows.length === 0 ? (
            <EmptyState title={status ? t('documents.noneWithStatus') : t('documents.none')}>
              <span data-testid="no-documents">
                {mayCreate ? t('documents.noneHint') : t('documents.noneHintReadOnly')}
              </span>
            </EmptyState>
          ) : (
            <Table data-testid="document-list">
              <TableHeader>
                <TableRow>
                  <TableHead>{t('documents.col.title')}</TableHead>
                  <TableHead>{t('documents.col.source')}</TableHead>
                  <TableHead>{t('documents.col.owner')}</TableHead>
                  <TableHead>{t('documents.col.version')}</TableHead>
                  <TableHead>{t('documents.col.status')}</TableHead>
                  <TableHead>{t('documents.col.reviewDue')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((d) => (
                  <TableRow key={d.id}>
                    <TableCell>
                      <Link href={`/documents/${d.id}`} className="font-medium underline">
                        {d.title}
                      </Link>
                      <div className="text-xs text-muted-foreground">{d.document_type}</div>
                    </TableCell>
                    <TableCell>
                      {t(SOURCE_LABEL_KEY[d.source])}
                      {d.template_code ? (
                        <div className="text-xs text-muted-foreground">{d.template_code}</div>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      {d.owner_user_id
                        ? (names.get(d.owner_user_id) ?? t('common.aTeamMember'))
                        : t('common.unassigned')}
                    </TableCell>
                    <TableCell>
                      {t('documents.versionNo', { n: d.current_version_no })}
                      {d.published_version_no ? (
                        <div className="text-xs text-muted-foreground">
                          {t('documents.publishedNo', { n: d.published_version_no })}
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <Badge variant={DOC_STATUS_VARIANT[d.status]}>
                        {t(DOC_STATUS_LABEL_KEY[d.status])}
                      </Badge>
                    </TableCell>
                    <TableCell>{d.review_due_at ? formatDate(d.review_due_at) : '—'}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function FilterLink({ href, active, label }: { href: string; active: boolean; label: string }) {
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={
        active
          ? 'rounded-md bg-muted px-2 py-1 font-medium'
          : 'rounded-md px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground'
      }
    >
      {label}
    </Link>
  );
}
