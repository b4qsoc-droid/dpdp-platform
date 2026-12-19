import type { Schemas } from '@dpdp/shared-types';
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { AccessDenied } from '@/components/access-denied';
import { ActionButton, ApiForm } from '@/components/consent/api-controls';
import { LoadError, PageHeader } from '@/components/consent/page-bits';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';

export const metadata: Metadata = { title: 'Privacy centre' };

export default async function PrivacyCentreSettingsPage() {
  const { membership } = await requireWorkspace();
  if (!roleMay(membership.role, 'manage', 'tenant_admin')) {
    return (
      <div className="grid gap-4">
        <PageHeader title="Privacy centre" />
        <AccessDenied what="privacy centre settings" />
      </div>
    );
  }
  const res = await api<Schemas['PrivacyCentreSettings']>('GET', '/api/v1/privacy-centre');
  // 404 means the centre has not been created yet: the settings form below creates it.
  if (!res.data && res.status !== 404) {
    return (
      <div className="grid gap-4">
        <PageHeader title="Privacy centre" />
        <LoadError result={res} what="The privacy centre settings" />
      </div>
    );
  }
  const c: Schemas['PrivacyCentreSettings'] = res.data ?? {
    id: '',
    slug: '',
    display_name: '',
    branding: {},
    is_published: false,
    published_at: null,
  };
  const created = res.data !== null;
  return (
    <div className="grid gap-6">
      <PageHeader
        title="Privacy centre"
        intro="The public page where people read your notices, manage consent, make requests and raise grievances."
      />
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            Status
            <Badge variant={c.is_published ? 'success' : 'secondary'} data-testid="centre-status">
              {c.is_published ? 'Published' : 'Not published'}
            </Badge>
          </CardTitle>
          <CardDescription>
            {c.is_published ? (
              <>
                Live at{' '}
                <Link className="text-primary underline" href={`/p/${c.slug}`}>
                  /p/{c.slug}
                </Link>{' '}
                since {formatDateTime(c.published_at)}.
              </>
            ) : (
              'Not visible to the public. Publishing needs a privacy contact (name and email) and at least one published notice.'
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!created ? (
            <p className="text-sm text-muted-foreground">Save the settings first, then publish.</p>
          ) : c.is_published ? (
            <ActionButton
              path="/api/v1/privacy-centre/unpublish"
              submit="Unpublish"
              variant="destructive"
              confirm="Unpublish? The public page and the links in your notices stop working."
              success="Unpublished."
              testId="unpublish-centre"
            />
          ) : (
            <ActionButton
              path="/api/v1/privacy-centre/publish"
              submit="Publish privacy centre"
              success="Published."
              testId="publish-centre"
            />
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Settings</CardTitle>
          <CardDescription>
            Only two colours can be set. A logo cannot be shown yet: the platform has no public file
            address for it in Phase 1.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ApiForm
            method="PUT"
            path="/api/v1/privacy-centre"
            submit="Save settings"
            success="Saved."
            keepValues
            testId="centre-settings"
            fields={[
              {
                name: 'slug',
                label: 'Address (slug)',
                required: true,
                minLength: 3,
                maxLength: 40,
                defaultValue: c.slug,
                hint: 'Lower-case letters, digits and hyphens. It cannot change while published.',
              },
              {
                name: 'display_name',
                label: 'Display name',
                required: true,
                minLength: 2,
                maxLength: 120,
                defaultValue: c.display_name,
              },
              {
                name: 'branding.primary_color',
                label: 'Primary colour (optional)',
                defaultValue: c.branding.primary_color ?? '',
                hint: 'Six-digit hex such as #1f4e79. Pick one with enough contrast against white.',
              },
              {
                name: 'branding.accent_color',
                label: 'Accent colour (optional)',
                defaultValue: c.branding.accent_color ?? '',
              },
            ]}
          />
        </CardContent>
      </Card>
    </div>
  );
}
