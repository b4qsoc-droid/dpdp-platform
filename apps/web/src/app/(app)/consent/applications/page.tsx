import type { Schemas } from '@dpdp/shared-types';
import {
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
import { ActionButton, ApiForm } from '@/components/consent/api-controls';
import { LoadError, MoreLink, PageHeader } from '@/components/consent/page-bits';
import { api } from '@/lib/api';
import { formatDate, formatDateTime } from '@/lib/format';
import { humanize, statusVariant } from '@/lib/labels';
import { roleMay } from '@/lib/role-hints';
import { sdkSnippet } from '@/lib/sdk-snippet';
import { requireWorkspace } from '@/lib/session';
import { getServer } from '@/lib/server';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('consent.applications.applications') };
}

const SCOPES: Schemas['ApiKeyScope'][] = ['consent:read', 'consent:write', 'notices:read'];

export default async function ApplicationsPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string }>;
}) {
  const t = await getT();
  const { cursor } = await searchParams;
  const { membership } = await requireWorkspace();
  const title = <PageHeader title={t('consent.applications.applications')} />;
  // Cosmetic gates (the API decides): applications, domains and subject-signing secrets need `manage` on
  // consent (CLIENT_ADMIN, PRIVACY_OFFICER); server API keys need `manage` on tenant_admin (CLIENT_ADMIN).
  if (!roleMay(membership.role, 'manage', 'consent')) {
    return (
      <div className="grid gap-4">
        {title}
        <AccessDenied what={t('consent.what.applicationsAndKeys')} />
      </div>
    );
  }
  const list = await api<Schemas['ApplicationPage']>(
    'GET',
    `/api/v1/applications?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
  );
  if (!list.data) {
    return (
      <div className="grid gap-4">
        {title}
        <LoadError result={list} what={t('consent.what.applicationList')} />
      </div>
    );
  }
  const secrets = new Map(
    await Promise.all(
      list.data.data.map(
        async (a) =>
          [
            a.id,
            await api<Schemas['SubjectSigningSecretList']>(
              'GET',
              `/api/v1/applications/${a.id}/subject-signing-secrets`,
            ),
          ] as const,
      ),
    ),
  );
  const apiBase = new URL(getServer().env.APP_BASE_URL).origin;
  const mayManageKeys = roleMay(membership.role, 'manage', 'tenant_admin');

  return (
    <div className="grid gap-6">
      <PageHeader
        title={t('consent.applications.applications')}
        intro="A website or app that shows your consent notice. Each has a public site key, verified domains and server API keys."
      />
      <Card>
        <CardHeader>
          <CardTitle>{t('consent.applications.addAnApplication')}</CardTitle>
        </CardHeader>
        <CardContent>
          <ApiForm
            path="/api/v1/applications"
            submit="Create application"
            success="Application created."
            fields={[
              {
                name: 'name',
                label: t('consent.applications.name'),
                required: true,
                minLength: 2,
                maxLength: 120,
              },
              {
                name: 'environment',
                label: t('consent.applications.environment'),
                type: 'select',
                defaultValue: 'PRODUCTION',
                options: ['DEVELOPMENT', 'STAGING', 'PRODUCTION'].map((v) => ({
                  value: v,
                  label: humanize(v),
                })),
              },
            ]}
          />
        </CardContent>
      </Card>

      {list.data.data.length === 0 ? (
        <EmptyState title={t('consent.applications.noApplicationsYet')}>
          {t('consent.applications.createOneAboveThenVerify')}
        </EmptyState>
      ) : null}

      {list.data.data.map((app) => (
        <Card key={app.id} data-testid={`application-${app.name}`}>
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2">
              {app.name}
              <Badge variant="outline">{humanize(app.environment)}</Badge>
              <Badge variant={statusVariant(app.status)}>{humanize(app.status)}</Badge>
            </CardTitle>
            <CardDescription>
              {t('consent.applications.created', {
                created_at: formatDate(app.created_at),
              })}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-6">
            <section aria-label={t('consent.applications.installSnippet')} className="grid gap-2">
              <h3 className="font-medium">{t('consent.applications.installSnippet')}</h3>
              <p className="text-sm text-muted-foreground">
                {t.rich(
                  'consent.applications.installNote',
                  { code: (c) => <code>{c}</code> },
                  { host: '<sdk-host>' },
                )}
              </p>
              <pre
                className="overflow-x-auto rounded-md border bg-muted p-3 text-xs"
                data-testid="install-snippet"
              >
                {sdkSnippet(app.site_key, apiBase)}
              </pre>
            </section>

            <Link
              href={`/consent/applications/${app.id}/cookies`}
              className="text-sm text-primary underline"
              data-testid={`cookies-${app.name}`}
            >
              {t('consent.cookies.title')}
            </Link>

            <section aria-label={t('consent.applications.domains')} className="grid gap-3">
              <h3 className="font-medium">{t('consent.applications.domains')}</h3>
              {app.domains.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {t('consent.applications.noDomainsTheSdkWorks')}
                </p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('consent.applications.host')}</TableHead>
                      <TableHead>{t('consent.applications.method')}</TableHead>
                      <TableHead>{t('consent.applications.status')}</TableHead>
                      <TableHead>{t('consent.applications.lastChecked')}</TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {app.domains.map((d) => (
                      <TableRow key={d.id}>
                        <TableCell>{d.hostname}</TableCell>
                        <TableCell>
                          {d.method === 'DNS_TXT'
                            ? t('consent.applications.dnsTxtRecord')
                            : humanize(d.method)}
                        </TableCell>
                        <TableCell>
                          <Badge variant={statusVariant(d.status)}>{humanize(d.status)}</Badge>
                        </TableCell>
                        <TableCell>{formatDateTime(d.last_checked_at)}</TableCell>
                        <TableCell className="text-right">
                          {d.status !== 'VERIFIED' && d.status !== 'REVOKED' ? (
                            <ActionButton
                              path={`/api/v1/applications/${app.id}/domains/${d.id}/verify`}
                              submit="Check DNS now"
                              variant="outline"
                              success="Checked. The status above shows the result."
                              testId={`verify-${d.hostname}`}
                            />
                          ) : null}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
              <p className="text-sm text-muted-foreground">
                {t.rich('consent.applications.verificationIsByADns', {
                  code: (c) => <code>{c}</code>,
                  code2: (c) => <code>{c}</code>,
                })}
              </p>
              <ApiForm
                path={`/api/v1/applications/${app.id}/domains`}
                submit="Add domain"
                success="Domain added. Create the DNS record below, then check it."
                testId={`add-domain-${app.name}`}
                fixed={{ method: 'DNS_TXT' }}
                reveal={[
                  { key: 'verification_token', label: t('consent.applications.verificationToken') },
                  { key: 'dns_txt_record_name', label: t('consent.applications.dnsTxtRecordName') },
                  {
                    key: 'dns_txt_record_value',
                    label: t('consent.applications.dnsTxtRecordValue'),
                  },
                ]}
                fields={[
                  {
                    name: 'hostname',
                    label: t('consent.applications.hostName'),
                    required: true,
                    hint: t('consent.applications.hostOnlyForExampleWww'),
                  },
                ]}
              />
            </section>

            <section aria-label={t('consent.applications.apiKeys')} className="grid gap-3">
              <h3 className="font-medium">{t('consent.applications.apiKeys')}</h3>
              <p className="text-sm text-muted-foreground">
                {t('consent.applications.forYourServersOnlyA')}
              </p>
              {app.api_keys.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {t('consent.applications.noApiKeys')}
                </p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('consent.applications.name')}</TableHead>
                      <TableHead>{t('consent.applications.prefix')}</TableHead>
                      <TableHead>{t('consent.applications.scopes')}</TableHead>
                      <TableHead>{t('consent.applications.expires')}</TableHead>
                      <TableHead>{t('consent.applications.status')}</TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {app.api_keys.map((k) => (
                      <TableRow key={k.id}>
                        <TableCell>{k.name}</TableCell>
                        <TableCell>
                          <code className="text-xs">{k.prefix}</code>
                        </TableCell>
                        <TableCell className="text-xs">{k.scopes.join(', ')}</TableCell>
                        <TableCell>{formatDate(k.expires_at)}</TableCell>
                        <TableCell>
                          <Badge variant={k.revoked_at ? 'destructive' : 'success'}>
                            {k.revoked_at
                              ? t('consent.applications.revoked')
                              : t('consent.applications.active')}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          {k.revoked_at || !mayManageKeys ? null : (
                            <div className="grid justify-items-end gap-2">
                              <ActionButton
                                path={`/api/v1/api-keys/${k.id}/rotate`}
                                submit="Rotate"
                                variant="outline"
                                confirm="Rotating creates a new key. The old key keeps working until you revoke it."
                                success="New key created."
                                reveal={[
                                  { key: 'secret', label: t('consent.applications.apiKey') },
                                ]}
                                testId={`rotate-${k.name}`}
                              />
                              <ActionButton
                                path={`/api/v1/api-keys/${k.id}/revoke`}
                                submit="Revoke"
                                variant="destructive"
                                confirm="Revoke this key? Servers using it stop working at once."
                                success="Key revoked."
                                testId={`revoke-${k.name}`}
                              />
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
              {mayManageKeys ? null : (
                <p
                  className="text-sm text-muted-foreground"
                  data-testid={`keys-admin-only-${app.name}`}
                >
                  {t('consent.applications.apiKeysAdminOnly')}
                </p>
              )}
              {mayManageKeys ? (
                <ApiForm
                  path={`/api/v1/applications/${app.id}/api-keys`}
                  submit="Create API key"
                  success="API key created."
                  testId={`create-key-${app.name}`}
                  reveal={[{ key: 'secret', label: t('consent.applications.apiKey') }]}
                  fields={[
                    {
                      name: 'name',
                      label: t('consent.applications.keyName'),
                      required: true,
                      minLength: 2,
                      maxLength: 120,
                    },
                    {
                      name: 'scopes',
                      label: t('consent.applications.scopes'),
                      type: 'checkboxes',
                      options: SCOPES.map((s) => ({ value: s, label: s })),
                      hint: t('consent.applications.chooseAtLeastOneGive'),
                    },
                    {
                      name: 'expires_at',
                      label: t('consent.applications.expiresUtcOptional'),
                      type: 'datetime',
                      nullable: true,
                    },
                  ]}
                />
              ) : null}
            </section>

            <section aria-label={t('consent.applications.subjectSecrets')} className="grid gap-3">
              <h3 className="font-medium">{t('consent.applications.subjectSecrets')}</h3>
              <p className="text-sm text-muted-foreground">
                {t('consent.applications.subjectSecretsIntro')}
              </p>
              {!secrets.get(app.id)?.data ? (
                <LoadError
                  result={secrets.get(app.id)!}
                  what={t('consent.applications.loadSubjectSecretsFailed')}
                />
              ) : secrets.get(app.id)!.data!.data.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {t('consent.applications.noSubjectSecrets')}
                </p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('consent.applications.prefix')}</TableHead>
                      <TableHead>{t('consent.applications.keyId')}</TableHead>
                      <TableHead>{t('consent.applications.createdColumn')}</TableHead>
                      <TableHead>{t('consent.applications.status')}</TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {secrets.get(app.id)!.data!.data.map((k) => (
                      <TableRow key={k.id}>
                        <TableCell>
                          <code className="text-xs">{k.prefix}</code>
                        </TableCell>
                        <TableCell>
                          <code className="text-xs">{k.kid}</code>
                        </TableCell>
                        <TableCell>{formatDate(k.created_at)}</TableCell>
                        <TableCell>
                          <Badge variant={k.revoked_at ? 'destructive' : 'success'}>
                            {k.revoked_at
                              ? t('consent.applications.revoked')
                              : t('consent.applications.active')}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          {k.revoked_at ? null : (
                            <div className="grid justify-items-end gap-2">
                              <ActionButton
                                path={`/api/v1/subject-signing-secrets/${k.id}/rotate`}
                                submit="Rotate"
                                variant="outline"
                                confirm="Rotating creates a new secret. The old one keeps working until you revoke it."
                                success="New secret created."
                                reveal={[
                                  { key: 'secret', label: t('consent.applications.subjectSecret') },
                                ]}
                                testId={`rotate-secret-${k.kid}`}
                              />
                              <ActionButton
                                path={`/api/v1/subject-signing-secrets/${k.id}/revoke`}
                                submit="Revoke"
                                variant="destructive"
                                confirm="Revoke this secret? Tokens signed with it stop working at once."
                                success="Secret revoked."
                                testId={`revoke-secret-${k.kid}`}
                              />
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
              <ApiForm
                path={`/api/v1/applications/${app.id}/subject-signing-secrets`}
                submit="Create subject-signing secret"
                success="Secret created."
                testId={`create-secret-${app.name}`}
                reveal={[{ key: 'secret', label: t('consent.applications.subjectSecret') }]}
                fields={[]}
              />
            </section>
          </CardContent>
        </Card>
      ))}
      <MoreLink href="/consent/applications" cursor={list.data.next_cursor} />
    </div>
  );
}
