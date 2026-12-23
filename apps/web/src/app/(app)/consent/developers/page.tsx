import type { Schemas } from '@dpdp/shared-types';
import { Card, CardContent, CardHeader, CardTitle } from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { AccessDenied } from '@/components/access-denied';
import { LoadError, PageHeader } from '@/components/consent/page-bits';
import { api } from '@/lib/api';
import { roleMay } from '@/lib/role-hints';
import { sdkSnippet } from '@/lib/sdk-snippet';
import { requireWorkspace } from '@/lib/session';
import { getServer } from '@/lib/server';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('consent.developers.title') };
}

/** Code samples are code, not UI text. Every id and key is a placeholder: no secret is ever shown here. */
const TAG = `<script type="text/plain" data-dpdp-category="analytics"
  data-src="https://cdn.example.test/stats.js"></script>`;
const IDENTIFY = `window.dpdpQueue = window.dpdpQueue || [];
window.dpdpQueue.push(['identify', 'user-id-from-your-system']);
dpdp.setSubjectToken(() => fetch('/my-backend/subject-token').then((r) => r.text()));`;
const VALIDATE_REQUEST = `POST /api/v1/processing/validate
Authorization: Bearer <your server API key>
Content-Type: application/json

{
  "application_id": "<application id>",
  "subject_ref": "<your id for the person>",
  "purpose_id": "<purpose id>"
}`;
const VALIDATE_RESPONSE = `200 OK
{
  "decision": "ALLOW",            // ALLOW, DENY or REVIEW
  "decision_id": "<uuid>",        // every call is recorded under this id
  "reason": "CONSENT_GRANTED"     // or CONSENT_WITHDRAWN, CONSENT_DECLINED, NO_CONSENT, ...
}`;

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">{children}</CardContent>
    </Card>
  );
}
const Code = ({ children, testId }: { children: string; testId?: string }) => (
  <pre className="overflow-x-auto rounded-md border bg-muted p-3 text-xs" data-testid={testId}>
    {children}
  </pre>
);

export default async function DevelopersPage() {
  const t = await getT();
  const { membership } = await requireWorkspace();
  const header = (
    <PageHeader title={t('consent.developers.title')} intro={t('consent.developers.intro')} />
  );
  // Cosmetic gate (the API decides): `manage` on consent, i.e. CLIENT_ADMIN and PRIVACY_OFFICER.
  if (!roleMay(membership.role, 'manage', 'consent')) {
    return (
      <div className="grid gap-4">
        {header}
        <AccessDenied what={t('consent.developers.title')} />
      </div>
    );
  }
  const apps = await api<Schemas['ApplicationPage']>('GET', '/api/v1/applications?limit=50');
  if (!apps.data) {
    return (
      <div className="grid gap-4">
        {header}
        <LoadError result={apps} what={t('consent.developers.title')} />
      </div>
    );
  }
  const apiBase = new URL(getServer().env.APP_BASE_URL).origin;
  const path = (p: string) => <code>{p}</code>;

  return (
    <div className="grid gap-6">
      {header}
      <p className="text-xs text-muted-foreground">{t('consent.developers.docsNote')}</p>

      <Block title={t('consent.developers.installTitle')}>
        <p>{t('consent.developers.installBody')}</p>
        {apps.data.data.length === 0 ? (
          <p className="text-muted-foreground">{t('consent.developers.noApps')}</p>
        ) : (
          apps.data.data.map((a) => (
            <div key={a.id} className="grid gap-1" data-testid={`dev-app-${a.name}`}>
              <p className="font-medium">{a.name}</p>
              <Code testId={`dev-snippet-${a.name}`}>{sdkSnippet(a.site_key, apiBase)}</Code>
            </div>
          ))
        )}
        <p>{t('consent.developers.hostVerified')}</p>
      </Block>

      <Block title={t('consent.developers.tagTitle')}>
        <p>{t('consent.developers.tagBody')}</p>
        <Code>{TAG}</Code>
        <p>
          {t('consent.developers.limits')}{' '}
          <Link href="/consent/applications" className="text-primary underline">
            {t('consent.developers.cookiesLink')}
          </Link>
        </p>
      </Block>

      <Block title={t('consent.developers.signingTitle')}>
        <p>{t('consent.developers.signingIntro')}</p>
        <ol className="list-decimal pl-5">
          <li>{t('consent.developers.signing1')}</li>
          <li>{t('consent.developers.signing2')}</li>
          <li>{t('consent.developers.signing3')}</li>
          <li>{t('consent.developers.signing4')}</li>
        </ol>
        <Code>{IDENTIFY}</Code>
        <p>
          {t('consent.developers.fullGuide')} {path('docs/integration/subject-token.md')}
        </p>
      </Block>

      <Block title={t('consent.developers.validateTitle')}>
        <p>{t('consent.developers.validateBody')}</p>
        <Code testId="dev-validate-request">{VALIDATE_REQUEST}</Code>
        <Code testId="dev-validate-response">{VALIDATE_RESPONSE}</Code>
        <p>
          {t('consent.developers.keysAt')}{' '}
          <Link href="/consent/applications" className="text-primary underline">
            {t('consent.developers.keyList')}
          </Link>
        </p>
      </Block>

      <Block title={t('consent.developers.webhooksTitle')}>
        <p>{t('consent.developers.webhooksBody')}</p>
        <p>
          <Link href="/consent/webhooks" className="text-primary underline">
            {t('consent.developers.webhooksLink')}
          </Link>{' '}
          · {t('consent.developers.signatureGuide')} {path('docs/webhooks.md')}
        </p>
      </Block>

      <Block title={t('consent.developers.sdkTitle')}>
        <p>{t('consent.developers.sdkBody')}</p>
        <ul className="list-disc pl-5">
          <li>{t('consent.developers.sdk1')}</li>
          <li>{t('consent.developers.sdk2')}</li>
          <li>{t('consent.developers.sdk3')}</li>
          <li>{t('consent.developers.sdk4')}</li>
          <li>{t('consent.developers.sdk5')}</li>
        </ul>
        <p>
          {t('consent.developers.sdkReadme')} {path('packages/web-sdk/README.md')}
        </p>
      </Block>
    </div>
  );
}
