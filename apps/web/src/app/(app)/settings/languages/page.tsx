import type { Schemas } from '@dpdp/shared-types';
import {
  Alert,
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@dpdp/ui';
import type { Metadata } from 'next';
import { AccessDenied } from '@/components/access-denied';
import { getT } from '@/i18n/server';
import { api } from '@/lib/api';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { LanguageToggle } from './language-toggle';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.languages') };
}

/**
 * The workspace's languages. Only languages the platform has APPROVED (translated and reviewed) can
 * be enabled; the other Eighth Schedule languages are listed as not yet available. Phase 1 approves
 * English only.
 */
export default async function LanguagesPage() {
  const { membership } = await requireWorkspace();
  const t = await getT();
  const result = await api<Schemas['TenantLanguageList']>('GET', '/api/v1/tenant/languages');
  if (!result.data) {
    if (result.status === 403 || result.status === 404)
      return <AccessDenied what={t('languages.theSettings')} />;
    return <Alert variant="warning">{t('languages.loadFailed')}</Alert>;
  }
  const mayManage = roleMay(membership.role, 'manage', 'tenant_admin');
  const rows = result.data.data;
  const approved = rows.filter((l) => l.platform_status === 'APPROVED');
  const pending = rows.filter((l) => l.platform_status !== 'APPROVED');

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('nav.languages')}</h1>
        <p className="text-sm text-muted-foreground">{t('languages.intro')}</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t('languages.available')}</CardTitle>
          <CardDescription>{t('languages.availableHint')}</CardDescription>
        </CardHeader>
        <CardContent>
          <Table data-testid="approved-languages">
            <TableHeader>
              <TableRow>
                <TableHead>{t('languages.col.language')}</TableHead>
                <TableHead>{t('languages.col.tag')}</TableHead>
                <TableHead>{t('languages.col.status')}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {approved.map((l) => (
                <TableRow key={l.locale} data-testid={`language-${l.locale}`}>
                  <TableCell>{l.english_name}</TableCell>
                  <TableCell className="font-mono text-xs">{l.locale}</TableCell>
                  <TableCell>
                    {l.is_default ? (
                      <Badge>{t('languages.default')}</Badge>
                    ) : l.enabled ? (
                      <Badge variant="success">{t('languages.enabled')}</Badge>
                    ) : (
                      <Badge variant="outline">{t('languages.off')}</Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    {mayManage && !l.is_default ? (
                      <LanguageToggle locale={l.locale} enabled={l.enabled} />
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {!mayManage ? (
            <p className="pt-3 text-xs text-muted-foreground">{t('languages.readOnly')}</p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('languages.notYet')}</CardTitle>
          <CardDescription>{t('languages.notYetHint')}</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="grid gap-2 text-sm sm:grid-cols-2" data-testid="unavailable-languages">
            {pending.map((l) => (
              <li key={l.locale} className="flex items-center justify-between gap-2">
                <span>
                  {l.english_name}{' '}
                  <span className="font-mono text-xs text-muted-foreground">{l.locale}</span>
                </span>
                <Badge variant="outline">{t('languages.notYetAvailable')}</Badge>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
