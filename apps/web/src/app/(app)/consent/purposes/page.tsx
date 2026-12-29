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
import { ActionButton, ApiForm, type FieldDef } from '@/components/consent/api-controls';
import { LoadError, MoreLink, PageHeader } from '@/components/consent/page-bits';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { humanize, statusVariant } from '@/lib/labels';
import { SecondApproverHint } from '@/components/second-approver-hint';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('consent.purposes.purposes') };
}

const CLAUSES: Schemas['LegitimateUseClause'][] = [
  'S7_A',
  'S7_B',
  'S7_C',
  'S7_D',
  'S7_E',
  'S7_F',
  'S7_G',
  'S7_H',
  'S7_I',
];

type Translate = Awaited<ReturnType<typeof getT>>;

const grounds = (t: Translate) => [
  { value: 'CONSENT', label: t('consent.purposes.consent') },
  { value: 'LEGITIMATE_USE', label: t('consent.purposes.legitimateUse') },
];

const purposeFields = (
  t: Translate,
  elements: { value: string; label: string }[],
  v?: Schemas['PurposeVersion'],
): FieldDef[] => [
  {
    name: 'name',
    label: t('consent.purposes.name'),
    required: !v,
    minLength: 2,
    maxLength: 160,
    defaultValue: v?.name,
  },
  {
    name: 'description',
    label: t('consent.purposes.description'),
    type: 'textarea',
    required: !v,
    minLength: 2,
    maxLength: 2000,
    defaultValue: v?.description,
  },
  {
    name: 'lawful_ground',
    label: t('consent.purposes.lawfulGround'),
    type: 'select',
    options: grounds(t),
    defaultValue: v?.lawful_ground ?? 'CONSENT',
  },
  {
    name: 'legitimate_use_clause',
    label: t('consent.purposes.section7ClauseLegitimateUse'),
    type: 'select',
    options: [
      { value: '', label: t('consent.purposes.notApplicable') },
      ...CLAUSES.map((c) => ({
        value: c,
        label: t('consent.purposes.clause', { clause: c.replace('S7_', '') }),
      })),
    ],
    defaultValue: v?.legitimate_use_clause ?? '',
    hint: t('consent.purposes.yourLegalOwnerConfirmsThe'),
  },
  {
    name: 'ground_rationale',
    label: t('consent.purposes.rationaleLegitimateUseOnly'),
    type: 'textarea',
    maxLength: 2000,
    defaultValue: v?.ground_rationale ?? '',
  },
  {
    name: 'data_element_ids',
    label: t('consent.purposes.personalDataUsed'),
    type: 'checkboxes',
    options: elements,
    defaultValue: v?.data_element_ids ?? [],
  },
  {
    name: 'retention_summary',
    label: t('consent.purposes.retentionSummaryOptional'),
    maxLength: 1000,
    defaultValue: v?.retention_summary ?? '',
  },
];

export default async function PurposesPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string }>;
}) {
  const t = await getT();
  const { cursor } = await searchParams;
  const { me, membership } = await requireWorkspace();
  const [purposes, elements] = await Promise.all([
    api<Schemas['PurposePage']>(
      'GET',
      `/api/v1/purposes?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
    ),
    api<Schemas['DataElementPage']>('GET', '/api/v1/data-elements?limit=100'),
  ]);
  if (!purposes.data || !elements.data) {
    return (
      <div className="grid gap-4">
        <PageHeader title={t('consent.purposes.purposes')} />
        <LoadError result={purposes.data ? elements : purposes} what={t('consent.what.purposes')} />
      </div>
    );
  }
  const mayCreate = roleMay(membership.role, 'create', 'consent');
  const mayApprove = roleMay(membership.role, 'approve', 'consent');
  const elementOptions = elements.data.data
    .filter((e) => e.is_active)
    .map((e) => ({ value: e.id, label: e.name }));
  const elementName = new Map(elements.data.data.map((e) => [e.id, e.name]));

  return (
    <div className="grid gap-6">
      <PageHeader
        title={t('consent.purposes.purposes')}
        intro="Why you process personal data. A purpose version must be approved by a different person before a notice can list it."
      />

      <Card>
        <CardHeader>
          <CardTitle>{t('consent.purposes.personalDataElements')}</CardTitle>
          <CardDescription>{t('consent.purposes.theKindsOfDataYour')}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {elements.data.data.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t('consent.purposes.noneYetAddAtLeast')}
            </p>
          ) : (
            <ul className="flex flex-wrap gap-2" data-testid="data-elements">
              {elements.data.data.map((e) => (
                <li key={e.id}>
                  <Badge variant={e.is_active ? 'secondary' : 'outline'}>{e.name}</Badge>
                </li>
              ))}
            </ul>
          )}
          {mayCreate ? (
            <ApiForm
              path="/api/v1/data-elements"
              submit="Add data element"
              success="Data element added."
              fields={[
                {
                  name: 'name',
                  label: t('consent.purposes.name'),
                  required: true,
                  minLength: 2,
                  maxLength: 120,
                },
                {
                  name: 'description',
                  label: t('consent.purposes.descriptionOptional'),
                  maxLength: 500,
                },
              ]}
            />
          ) : null}
        </CardContent>
      </Card>

      {mayCreate ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('consent.purposes.createAPurpose')}</CardTitle>
          </CardHeader>
          <CardContent>
            <ApiForm
              path="/api/v1/purposes"
              submit="Create purpose"
              success="Purpose created as a draft (version 1)."
              testId="create-purpose"
              errors={{ purpose_key_exists: t('consent.purposes.aPurposeWithThisKey') }}
              fields={[
                {
                  name: 'key',
                  label: t('consent.purposes.key'),
                  required: true,
                  hint: t('consent.purposes.lowerCaseLettersDigitsAnd'),
                },
                ...purposeFields(t, elementOptions),
              ]}
            />
          </CardContent>
        </Card>
      ) : null}

      {purposes.data.data.length === 0 ? (
        <EmptyState title={t('consent.purposes.noPurposesYet')}>
          {t('consent.purposes.createTheFirstOneAbove')}
        </EmptyState>
      ) : null}

      {mayApprove &&
      purposes.data.data.some((p) =>
        p.versions.some((v) => v.status === 'PENDING_APPROVAL' && v.created_by_id === me.user.id),
      ) ? (
        <SecondApproverHint mayInvite={roleMay(membership.role, 'manage', 'tenant_admin')} />
      ) : null}

      {purposes.data.data.map((p) => {
        const latest = p.versions[p.versions.length - 1];
        return (
          <Card key={p.id} data-testid={`purpose-${p.key}`}>
            <CardHeader>
              <CardTitle className="flex flex-wrap items-center gap-2">
                {latest?.name ?? p.key}
                <code className="text-xs font-normal">{p.key}</code>
                <Badge variant={statusVariant(p.status)}>{humanize(p.status)}</Badge>
              </CardTitle>
              <CardDescription>
                {t('consent.purposes.createdCreatedAt', { created_at: formatDate(p.created_at) })}
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('consent.purposes.version')}</TableHead>
                    <TableHead>{t('consent.purposes.ground')}</TableHead>
                    <TableHead>{t('consent.purposes.data')}</TableHead>
                    <TableHead>{t('consent.purposes.status')}</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {p.versions.map((v) => (
                    <TableRow key={v.id}>
                      <TableCell>
                        {t('consent.purposes.vVersion', { version: v.version })}
                      </TableCell>
                      <TableCell>{humanize(v.lawful_ground)}</TableCell>
                      <TableCell className="text-xs">
                        {v.data_element_ids
                          .map((id) => elementName.get(id) ?? t('consent.purposes.unknown'))
                          .join(', ') || '–'}
                      </TableCell>
                      <TableCell>
                        <Badge variant={statusVariant(v.status)}>{humanize(v.status)}</Badge>
                      </TableCell>
                      <TableCell>
                        <div className="grid justify-items-end gap-2">
                          {v.status === 'DRAFT' && mayCreate ? (
                            <ActionButton
                              path={`/api/v1/purpose-versions/${v.id}/submit`}
                              submit="Submit for approval"
                              variant="outline"
                              success="Submitted."
                              testId={`submit-${p.key}-v${v.version}`}
                            />
                          ) : null}
                          {v.status === 'PENDING_APPROVAL' && mayApprove ? (
                            v.created_by_id === me.user.id ? (
                              <span className="text-xs text-muted-foreground">
                                {t('consent.purposes.anotherPersonMustApproveThis')}
                              </span>
                            ) : (
                              <ActionButton
                                path={`/api/v1/purpose-versions/${v.id}/approve`}
                                submit="Approve"
                                success="Approved."
                                testId={`approve-${p.key}-v${v.version}`}
                              />
                            )
                          ) : null}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>

              {latest?.ground_rationale ? (
                <p className="text-sm text-muted-foreground">
                  {t('consent.purposes.rationaleVVersionGroundRationale', {
                    version: latest.version,
                    ground_rationale: latest.ground_rationale,
                  })}
                </p>
              ) : null}

              {p.status === 'ACTIVE' && mayCreate ? (
                <details className="rounded-md border p-3">
                  <summary className="cursor-pointer text-sm font-medium">
                    {t('consent.purposes.newVersion')}
                  </summary>
                  <div className="mt-3">
                    <ApiForm
                      path={`/api/v1/purposes/${p.id}/versions`}
                      submit="Create new version"
                      success="New draft version created."
                      testId={`new-version-${p.key}`}
                      keepValues
                      fields={purposeFields(t, elementOptions, latest)}
                    />
                  </div>
                </details>
              ) : null}

              {p.status === 'ACTIVE' && mayApprove ? (
                <ActionButton
                  path={`/api/v1/purposes/${p.id}/retire`}
                  submit="Retire purpose"
                  variant="destructive"
                  confirm="Retire this purpose? It cannot be used in new notices."
                  success="Purpose retired."
                  testId={`retire-${p.key}`}
                />
              ) : null}
            </CardContent>
          </Card>
        );
      })}
      <MoreLink href="/consent/purposes" cursor={purposes.data.next_cursor} />
    </div>
  );
}
