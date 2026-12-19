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
import { AccessDenied } from '@/components/access-denied';
import { ActionButton, ApiForm } from '@/components/consent/api-controls';
import { LoadError, MoreLink, PageHeader } from '@/components/consent/page-bits';
import { api } from '@/lib/api';
import { formatDate, formatDateTime } from '@/lib/format';
import { humanize, statusVariant } from '@/lib/labels';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { getServer } from '@/lib/server';

export const metadata: Metadata = { title: 'Applications' };

const SCOPES: Schemas['ApiKeyScope'][] = ['consent:read', 'consent:write', 'notices:read'];

export default async function ApplicationsPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string }>;
}) {
  const { cursor } = await searchParams;
  const { membership } = await requireWorkspace();
  const title = <PageHeader title="Applications" />;
  // Cosmetic gate: reading is allowed for more roles than managing, and API keys are for admins only.
  if (!roleMay(membership.role, 'manage', 'tenant_admin')) {
    return (
      <div className="grid gap-4">
        {title}
        <AccessDenied what="applications and API keys" />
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
        <LoadError result={list} what="The application list" />
      </div>
    );
  }
  const apiBase = new URL(getServer().env.APP_BASE_URL).origin;

  return (
    <div className="grid gap-6">
      <PageHeader
        title="Applications"
        intro="A website or app that shows your consent notice. Each has a public site key, verified domains and server API keys."
      />
      <Card>
        <CardHeader>
          <CardTitle>Add an application</CardTitle>
        </CardHeader>
        <CardContent>
          <ApiForm
            path="/api/v1/applications"
            submit="Create application"
            success="Application created."
            fields={[
              { name: 'name', label: 'Name', required: true, minLength: 2, maxLength: 120 },
              {
                name: 'environment',
                label: 'Environment',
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
        <EmptyState title="No applications yet">
          {'Create one above, then verify its domain and add the install snippet to your site.'}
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
            <CardDescription>Created {formatDate(app.created_at)}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-6">
            <section aria-label="Install snippet" className="grid gap-2">
              <h3 className="font-medium">Install snippet</h3>
              <p className="text-sm text-muted-foreground">
                The site key is public. Replace <code>&lt;sdk-host&gt;</code> with the address where
                you host the SDK file; the page must be on a verified domain below. The SDK is not
                hosted by this platform in Phase 1.
              </p>
              <pre
                className="overflow-x-auto rounded-md border bg-muted p-3 text-xs"
                data-testid="install-snippet"
              >{`<script
  src="https://<sdk-host>/dpdp/v1/sdk.js"
  data-site-key="${app.site_key}"
  data-api-base="${apiBase}"
  defer
></script>`}</pre>
            </section>

            <section aria-label="Domains" className="grid gap-3">
              <h3 className="font-medium">Domains</h3>
              {app.domains.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No domains. The SDK works only on a verified domain.
                </p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Host</TableHead>
                      <TableHead>Method</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Last checked</TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {app.domains.map((d) => (
                      <TableRow key={d.id}>
                        <TableCell>{d.hostname}</TableCell>
                        <TableCell>
                          {d.method === 'DNS_TXT' ? 'DNS TXT record' : humanize(d.method)}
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
                Verification is by a DNS TXT record: <code>_dpdp-verify.&lt;host&gt;</code> with the
                value <code>dpdp-verify=&lt;token&gt;</code>. The token is shown once when you add
                the host. Verification by a file on your site (HTTP file) is not available yet.
              </p>
              <ApiForm
                path={`/api/v1/applications/${app.id}/domains`}
                submit="Add domain"
                success="Domain added. Create the DNS record below, then check it."
                testId={`add-domain-${app.name}`}
                fixed={{ method: 'DNS_TXT' }}
                reveal={[
                  { key: 'verification_token', label: 'Verification token' },
                  { key: 'dns_txt_record_name', label: 'DNS TXT record name' },
                  { key: 'dns_txt_record_value', label: 'DNS TXT record value' },
                ]}
                fields={[
                  {
                    name: 'hostname',
                    label: 'Host name',
                    required: true,
                    hint: 'Host only, for example www.example.test. No https:// or path.',
                  },
                ]}
              />
            </section>

            <section aria-label="API keys" className="grid gap-3">
              <h3 className="font-medium">API keys</h3>
              <p className="text-sm text-muted-foreground">
                For your servers only. A key is shown once when created or rotated.
              </p>
              {app.api_keys.length === 0 ? (
                <p className="text-sm text-muted-foreground">No API keys.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Name</TableHead>
                      <TableHead>Prefix</TableHead>
                      <TableHead>Scopes</TableHead>
                      <TableHead>Expires</TableHead>
                      <TableHead>Status</TableHead>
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
                            {k.revoked_at ? 'Revoked' : 'Active'}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          {k.revoked_at ? null : (
                            <div className="grid justify-items-end gap-2">
                              <ActionButton
                                path={`/api/v1/api-keys/${k.id}/rotate`}
                                submit="Rotate"
                                variant="outline"
                                confirm="Rotating creates a new key. The old key keeps working until you revoke it."
                                success="New key created."
                                reveal={[{ key: 'secret', label: 'API key' }]}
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
              <ApiForm
                path={`/api/v1/applications/${app.id}/api-keys`}
                submit="Create API key"
                success="API key created."
                testId={`create-key-${app.name}`}
                reveal={[{ key: 'secret', label: 'API key' }]}
                fields={[
                  { name: 'name', label: 'Key name', required: true, minLength: 2, maxLength: 120 },
                  {
                    name: 'scopes',
                    label: 'Scopes',
                    type: 'checkboxes',
                    options: SCOPES.map((s) => ({ value: s, label: s })),
                    hint: 'Choose at least one. Give a key only what the server needs.',
                  },
                  {
                    name: 'expires_at',
                    label: 'Expires (UTC, optional)',
                    type: 'datetime',
                    nullable: true,
                  },
                ]}
              />
            </section>
          </CardContent>
        </Card>
      ))}
      <MoreLink href="/consent/applications" cursor={list.data.next_cursor} />
    </div>
  );
}
