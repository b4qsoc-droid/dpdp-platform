import type { Schemas } from '@dpdp/shared-types';
import {
  Alert,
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
import { getT } from '@/i18n/server';
import { api } from '@/lib/api';
import { CATALOGUE_STATUS_LABEL_KEY, CATALOGUE_STATUS_VARIANT } from '@/lib/catalogue-labels';
import { formatDateTime } from '@/lib/format';
import { requireStaff } from '@/lib/session';
import { ImportCatalogueForm } from './import-form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.catalogues') };
}

type Version = Schemas['AdminCatalogueVersion'];

/** Versions grouped by framework, keeping the API's order (newest import first) inside each group. */
function byFramework(versions: Version[]) {
  const groups = new Map<string, { code: string; name: string; versions: Version[] }>();
  for (const v of versions) {
    const group = groups.get(v.framework_code) ?? {
      code: v.framework_code,
      name: v.framework_name,
      versions: [],
    };
    group.versions.push(v);
    groups.set(v.framework_code, group);
  }
  return [...groups.values()];
}

/**
 * The regulatory catalogue console. Catalogues are imported exactly as the GRC owner supplied them;
 * the platform writes no catalogue content (CLAUDE.md rule 8). A version reaches workspaces only once
 * published, and publishing needs the operator to confirm the GRC owner approved that content.
 */
export default async function CataloguesPage() {
  const me = await requireStaff();
  const t = await getT();
  const result = await api<Schemas['AdminCatalogueVersionList']>(
    'GET',
    '/api/v1/admin/catalogue/versions',
  );
  if (!result.data) {
    if (result.status === 403) return <AccessDenied what={t('catalogues.theConsole')} />;
    return <Alert variant="warning">{t('catalogues.loadFailed')}</Alert>;
  }
  // catalogue.manage is SUPER_ADMIN only; the API enforces it, this only hides the controls.
  const mayManage = me.platform_role === 'SUPER_ADMIN';
  const groups = byFramework(result.data.data);

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('catalogues.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('catalogues.intro')}</p>
      </div>

      {mayManage ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('catalogues.importTitle')}</CardTitle>
            <CardDescription>{t('catalogues.importHint')}</CardDescription>
          </CardHeader>
          <CardContent>
            <ImportCatalogueForm />
          </CardContent>
        </Card>
      ) : (
        <p className="text-sm text-muted-foreground" data-testid="catalogues-read-only">
          {t('catalogues.readOnly')}
        </p>
      )}

      {groups.length === 0 ? (
        <EmptyState title={t('catalogues.none')}>
          <span data-testid="no-catalogues">{t('catalogues.noneHint')}</span>
        </EmptyState>
      ) : (
        groups.map((group) => (
          <Card key={group.code} data-testid={`framework-${group.code}`}>
            <CardHeader>
              <CardTitle>
                <span className="font-mono">{group.code}</span> · {group.name}
              </CardTitle>
              <CardDescription>
                {t('catalogues.versionCount', { n: group.versions.length })}
              </CardDescription>
            </CardHeader>
            <CardContent className="p-2">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('catalogues.col.version')}</TableHead>
                    <TableHead>{t('catalogues.col.status')}</TableHead>
                    <TableHead>{t('catalogues.col.contents')}</TableHead>
                    <TableHead>{t('catalogues.col.imported')}</TableHead>
                    <TableHead>{t('catalogues.col.effective')}</TableHead>
                    <TableHead>{t('catalogues.col.approved')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {group.versions.map((v) => (
                    <TableRow key={v.id} data-testid={`catalogue-version-${v.version}`}>
                      <TableCell>
                        <Link
                          className="font-mono font-medium text-primary underline-offset-2 hover:underline"
                          href={`/admin/catalogues/${v.id}`}
                        >
                          {v.version}
                        </Link>
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={CATALOGUE_STATUS_VARIANT[v.status]}
                          data-testid="catalogue-status"
                        >
                          {t(CATALOGUE_STATUS_LABEL_KEY[v.status])}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {t('catalogues.countsShort', {
                          questions: v.counts.questions,
                          requirements: v.counts.requirements,
                          controls: v.counts.controls,
                        })}
                      </TableCell>
                      <TableCell className="text-xs">{formatDateTime(v.created_at)}</TableCell>
                      <TableCell className="text-xs">{formatDateTime(v.effective_at)}</TableCell>
                      <TableCell className="text-xs" data-testid="catalogue-approval">
                        {v.approved_at ? (
                          <>
                            <div>{formatDateTime(v.approved_at)}</div>
                            <div className="text-muted-foreground">
                              {v.approved_by?.email ?? t('catalogues.approverUnknown')}
                            </div>
                          </>
                        ) : (
                          '–'
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        ))
      )}
    </div>
  );
}
