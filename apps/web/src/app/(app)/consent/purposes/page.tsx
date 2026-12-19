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
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';

export const metadata: Metadata = { title: 'Purposes' };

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

const GROUNDS = [
  { value: 'CONSENT', label: 'Consent' },
  { value: 'LEGITIMATE_USE', label: 'Legitimate use' },
];

const purposeFields = (
  elements: { value: string; label: string }[],
  v?: Schemas['PurposeVersion'],
): FieldDef[] => [
  {
    name: 'name',
    label: 'Name',
    required: !v,
    minLength: 2,
    maxLength: 160,
    defaultValue: v?.name,
  },
  {
    name: 'description',
    label: 'Description',
    type: 'textarea',
    required: !v,
    minLength: 2,
    maxLength: 2000,
    defaultValue: v?.description,
  },
  {
    name: 'lawful_ground',
    label: 'Lawful ground',
    type: 'select',
    options: GROUNDS,
    defaultValue: v?.lawful_ground ?? 'CONSENT',
  },
  {
    name: 'legitimate_use_clause',
    label: 'Section 7 clause (legitimate use only)',
    type: 'select',
    options: [
      { value: '', label: 'Not applicable' },
      ...CLAUSES.map((c) => ({ value: c, label: c.replace('S7_', 'Section 7(') + ')' })),
    ],
    defaultValue: v?.legitimate_use_clause ?? '',
    hint: 'Your legal owner confirms the clause. The platform does not decide whether it applies.',
  },
  {
    name: 'ground_rationale',
    label: 'Rationale (legitimate use only)',
    type: 'textarea',
    maxLength: 2000,
    defaultValue: v?.ground_rationale ?? '',
  },
  {
    name: 'data_element_ids',
    label: 'Personal data used',
    type: 'checkboxes',
    options: elements,
    defaultValue: v?.data_element_ids ?? [],
  },
  {
    name: 'retention_summary',
    label: 'Retention (summary, optional)',
    maxLength: 1000,
    defaultValue: v?.retention_summary ?? '',
  },
];

export default async function PurposesPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string }>;
}) {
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
        <PageHeader title="Purposes" />
        <LoadError result={purposes.data ? elements : purposes} what="Purposes" />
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
        title="Purposes"
        intro="Why you process personal data. A purpose version must be approved by a different person before a notice can list it."
      />

      <Card>
        <CardHeader>
          <CardTitle>Personal data elements</CardTitle>
          <CardDescription>The kinds of data your purposes use.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {elements.data.data.length === 0 ? (
            <p className="text-sm text-muted-foreground">None yet. Add at least one.</p>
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
                { name: 'name', label: 'Name', required: true, minLength: 2, maxLength: 120 },
                { name: 'description', label: 'Description (optional)', maxLength: 500 },
              ]}
            />
          ) : null}
        </CardContent>
      </Card>

      {mayCreate ? (
        <Card>
          <CardHeader>
            <CardTitle>Create a purpose</CardTitle>
          </CardHeader>
          <CardContent>
            <ApiForm
              path="/api/v1/purposes"
              submit="Create purpose"
              success="Purpose created as a draft (version 1)."
              testId="create-purpose"
              errors={{ purpose_key_exists: 'A purpose with this key already exists.' }}
              fields={[
                {
                  name: 'key',
                  label: 'Key',
                  required: true,
                  hint: 'Lower-case letters, digits and underscores, starting with a letter. Cannot be changed.',
                },
                ...purposeFields(elementOptions),
              ]}
            />
          </CardContent>
        </Card>
      ) : null}

      {purposes.data.data.length === 0 ? (
        <EmptyState title="No purposes yet">{'Create the first one above.'}</EmptyState>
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
              <CardDescription>Created {formatDate(p.created_at)}</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Version</TableHead>
                    <TableHead>Ground</TableHead>
                    <TableHead>Data</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {p.versions.map((v) => (
                    <TableRow key={v.id}>
                      <TableCell>v{v.version}</TableCell>
                      <TableCell>{humanize(v.lawful_ground)}</TableCell>
                      <TableCell className="text-xs">
                        {v.data_element_ids
                          .map((id) => elementName.get(id) ?? 'Unknown')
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
                                Another person must approve this.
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
                  Rationale (v{latest.version}): {latest.ground_rationale}
                </p>
              ) : null}

              {p.status === 'ACTIVE' && mayCreate ? (
                <details className="rounded-md border p-3">
                  <summary className="cursor-pointer text-sm font-medium">New version</summary>
                  <div className="mt-3">
                    <ApiForm
                      path={`/api/v1/purposes/${p.id}/versions`}
                      submit="Create new version"
                      success="New draft version created."
                      testId={`new-version-${p.key}`}
                      keepValues
                      fields={purposeFields(elementOptions, latest)}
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
