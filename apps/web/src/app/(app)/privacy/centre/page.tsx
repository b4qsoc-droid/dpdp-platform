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
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('privacy.centre.privacyCentre') };
}

export default async function PrivacyCentreSettingsPage() {
  const t = await getT();
  const { membership } = await requireWorkspace();
  // Cosmetic gate (the API decides): `manage` on consent, i.e. CLIENT_ADMIN and PRIVACY_OFFICER.
  if (!roleMay(membership.role, 'manage', 'consent')) {
    return (
      <div className="grid gap-4">
        <PageHeader title={t('privacy.centre.privacyCentre')} />
        <AccessDenied what={t('consent.what.privacyCentreAccess')} />
      </div>
    );
  }
  const res = await api<Schemas['PrivacyCentreSettings']>('GET', '/api/v1/privacy-centre');
  // 404 means the centre has not been created yet: the settings form below creates it.
  if (!res.data && res.status !== 404) {
    return (
      <div className="grid gap-4">
        <PageHeader title={t('privacy.centre.privacyCentre')} />
        <LoadError result={res} what={t('consent.what.privacyCentre')} />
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
      <PageHeader title={t('privacy.centre.privacyCentre')} intro={t('privacy.centre.intro')}>
        <Link className="text-sm text-primary underline" href="/privacy/centre/contact">
          {t('privacy.centre.contactLink')}
        </Link>
      </PageHeader>
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            {t('privacy.centre.status')}
            <Badge variant={c.is_published ? 'success' : 'secondary'} data-testid="centre-status">
              {c.is_published ? t('privacy.centre.published') : t('privacy.centre.notPublished')}
            </Badge>
          </CardTitle>
          <CardDescription>
            {c.is_published
              ? t.rich(
                  'privacy.centre.liveAt',
                  {
                    link: (chunks) => (
                      <Link className="text-primary underline" href={`/p/${c.slug}`}>
                        {chunks}
                      </Link>
                    ),
                  },
                  { path: `/p/${c.slug}`, since: formatDateTime(c.published_at) },
                )
              : t('privacy.centre.notVisibleToThePublic')}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!created ? (
            <p className="text-sm text-muted-foreground">
              {t('privacy.centre.saveTheSettingsFirstThen')}
            </p>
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
          <CardTitle>{t('privacy.centre.settings')}</CardTitle>
          <CardDescription>{t('privacy.centre.onlyTwoColoursCanBe')}</CardDescription>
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
                label: t('privacy.centre.addressSlug'),
                required: true,
                minLength: 3,
                maxLength: 40,
                defaultValue: c.slug,
                hint: t('privacy.centre.lowerCaseLettersDigitsAnd'),
              },
              {
                name: 'display_name',
                label: t('privacy.centre.displayName'),
                required: true,
                minLength: 2,
                maxLength: 120,
                defaultValue: c.display_name,
              },
              {
                name: 'branding.primary_color',
                label: t('privacy.centre.primaryColourOptional'),
                defaultValue: c.branding.primary_color ?? '',
                hint: t('privacy.centre.sixDigitHexSuchAs'),
              },
              {
                name: 'branding.accent_color',
                label: t('privacy.centre.accentColourOptional'),
                defaultValue: c.branding.accent_color ?? '',
              },
            ]}
          />
        </CardContent>
      </Card>
    </div>
  );
}
