import type { Schemas } from '@dpdp/shared-types';
import {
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
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AccessDenied } from '@/components/access-denied';
import { ActionButton, ApiForm } from '@/components/consent/api-controls';
import { LoadError, PageHeader } from '@/components/consent/page-bits';
import { api } from '@/lib/api';
import { humanize } from '@/lib/labels';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('consent.cookies.title') };
}

export default async function CookiesPage({ params }: { params: Promise<{ id: string }> }) {
  const t = await getT();
  const { id } = await params;
  const { membership } = await requireWorkspace();
  const enc = encodeURIComponent(id);
  const [cats, purposes] = await Promise.all([
    api<Schemas['CookieCategoryPage']>(
      'GET',
      `/api/v1/applications/${enc}/cookie-categories?limit=50`,
    ),
    api<Schemas['PurposePage']>('GET', '/api/v1/purposes?limit=100'),
  ]);
  // An application that does not exist (or is another workspace's) is a 404 like every other detail screen.
  if (cats.status === 404) notFound();
  if (cats.status === 403) {
    return (
      <div className="grid gap-4">
        <PageHeader title={t('consent.cookies.title')} />
        <AccessDenied what={t('consent.cookies.title')} />
      </div>
    );
  }
  if (!cats.data) {
    return (
      <div className="grid gap-4">
        <PageHeader title={t('consent.cookies.title')} />
        <LoadError result={cats} what={t('consent.cookies.title')} />
      </div>
    );
  }
  const categories = cats.data.data;
  // A category holds up to 200 trackers and a page is at most 100: follow the cursor.
  const allTrackers = async (categoryId: string) => {
    const out: Schemas['Tracker'][] = [];
    let cursor: string | null | undefined;
    do {
      const r = await api<Schemas['TrackerPage']>(
        'GET',
        `/api/v1/cookie-categories/${categoryId}/trackers?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      if (!r.data) break;
      out.push(...r.data.data);
      cursor = r.data.next_cursor;
    } while (cursor);
    return out;
  };
  const trackerLists = await Promise.all(categories.map((c) => allTrackers(c.id)));
  const trackers = new Map(categories.map((c, i) => [c.id, trackerLists[i]!]));
  const mayCreate = roleMay(membership.role, 'create', 'consent');
  const mayUpdate = roleMay(membership.role, 'update', 'consent');

  // The picker offers only what the API accepts: an ACTIVE purpose with an APPROVED CONSENT version.
  const purposeOptions = (purposes.data?.data ?? []).flatMap((p) => {
    if (p.status !== 'ACTIVE') return [];
    const v = p.versions
      .filter((x) => x.status === 'APPROVED' && x.lawful_ground === 'CONSENT')
      .sort((a, b) => b.version - a.version)[0];
    return v ? [{ value: p.id, label: `${v.name} (${p.key})` }] : [];
  });
  const purposeLabel = new Map(purposeOptions.map((o) => [o.value, o.label]));

  // What the SDK will receive in `cookie_categories`: configured categories and ACTIVE trackers only,
  // essential first, then by display order (the order of /sdk/config).
  const preview = [...categories]
    .sort((a, b) => Number(b.essential) - Number(a.essential) || a.display_order - b.display_order)
    .map((c) => ({
      key: c.key,
      name: c.name,
      description: c.description,
      essential: c.essential,
      purpose_id: c.purpose_id,
      trackers: (trackers.get(c.id) ?? [])
        .filter((x) => x.is_active)
        .map((x) => ({ type: x.type, pattern: x.pattern })),
    }));

  return (
    <div className="grid gap-6">
      <PageHeader title={t('consent.cookies.title')} intro={t('consent.cookies.intro')}>
        <Link href="/consent/applications" className="text-sm text-primary underline">
          {t('consent.cookies.back')}
        </Link>
      </PageHeader>
      <p className="text-sm text-muted-foreground">{t('consent.cookies.limit')}</p>

      {mayCreate ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('consent.cookies.addCategory')}</CardTitle>
            <CardDescription>{t('consent.cookies.keyFixed')}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-6 lg:grid-cols-2">
            {(['essential', 'consent'] as const).map((kind) => (
              <ApiForm
                key={kind}
                path={`/api/v1/applications/${enc}/cookie-categories`}
                testId={`add-category-${kind}`}
                submit={
                  kind === 'essential'
                    ? t('consent.cookies.addEssential')
                    : t('consent.cookies.addConsent')
                }
                fixed={{ essential: kind === 'essential' }}
                errors={{ category_limit: t('consent.cookies.categoryLimit') }}
                fields={[
                  {
                    name: 'key',
                    label: t('consent.cookies.key'),
                    required: true,
                    hint: t('consent.cookies.keyHint'),
                    minLength: 2,
                    maxLength: 63,
                  },
                  {
                    name: 'name',
                    label: t('consent.cookies.name'),
                    required: true,
                    minLength: 2,
                    maxLength: 120,
                  },
                  {
                    name: 'description',
                    label: t('consent.cookies.description'),
                    required: true,
                    minLength: 2,
                    maxLength: 1000,
                  },
                  ...(kind === 'consent'
                    ? [
                        {
                          name: 'purpose_id',
                          label: t('consent.cookies.purpose'),
                          type: 'select' as const,
                          required: true,
                          options: purposeOptions,
                          hint:
                            purposeOptions.length === 0
                              ? t('consent.cookies.noPurposes')
                              : t('consent.cookies.purposeHint'),
                        },
                      ]
                    : []),
                  {
                    name: 'display_order',
                    label: t('consent.cookies.order'),
                    type: 'number' as const,
                  },
                ]}
              />
            ))}
          </CardContent>
        </Card>
      ) : null}

      {categories.length === 0 ? (
        <p className="text-sm text-muted-foreground" data-testid="no-categories">
          {t('consent.cookies.none')}
        </p>
      ) : null}

      {categories.map((c) => (
        <Card key={c.id} data-testid={`category-${c.key}`}>
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2">
              {c.name}
              <code className="text-xs">{c.key}</code>
              <Badge variant={c.essential ? 'secondary' : 'outline'}>
                {c.essential ? t('consent.cookies.essential') : t('consent.cookies.needsConsent')}
              </Badge>
            </CardTitle>
            <CardDescription>
              {c.description}
              {c.purpose_id
                ? ` · ${t('consent.cookies.controlledBy', { purpose: purposeLabel.get(c.purpose_id) ?? t('consent.cookies.anotherPurpose') })}`
                : ''}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-5">
            {(trackers.get(c.id) ?? []).length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('consent.cookies.noTrackers')}</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('consent.cookies.name')}</TableHead>
                    <TableHead>{t('consent.cookies.type')}</TableHead>
                    <TableHead>{t('consent.cookies.pattern')}</TableHead>
                    <TableHead>{t('consent.cookies.active')}</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(trackers.get(c.id) ?? []).map((x) => (
                    <TableRow key={x.id}>
                      <TableCell>
                        {x.name}
                        {x.provider ? ` (${x.provider})` : ''}
                      </TableCell>
                      <TableCell>{humanize(x.type)}</TableCell>
                      <TableCell>
                        <code>{x.pattern}</code>
                      </TableCell>
                      <TableCell>
                        <Badge variant={x.is_active ? 'success' : 'outline'}>
                          {x.is_active ? t('consent.cookies.on') : t('consent.cookies.off')}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        {mayUpdate ? (
                          <ActionButton
                            path={`/api/v1/trackers/${x.id}`}
                            method="PATCH"
                            fixed={{ is_active: !x.is_active }}
                            variant="outline"
                            submit={
                              x.is_active
                                ? t('consent.cookies.switchOff')
                                : t('consent.cookies.switchOn')
                            }
                            success={t('consent.cookies.saved')}
                            testId={`toggle-${c.key}-${x.pattern}`}
                          />
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}

            {mayCreate ? (
              <ApiForm
                path={`/api/v1/cookie-categories/${c.id}/trackers`}
                testId={`add-tracker-${c.key}`}
                submit={t('consent.cookies.addTracker')}
                errors={{
                  tracker_exists: t('consent.cookies.trackerExists'),
                  tracker_limit: t('consent.cookies.trackerLimit'),
                }}
                fields={[
                  {
                    name: 'name',
                    label: t('consent.cookies.name'),
                    required: true,
                    minLength: 2,
                    maxLength: 120,
                  },
                  { name: 'provider', label: t('consent.cookies.provider'), maxLength: 120 },
                  {
                    name: 'type',
                    label: t('consent.cookies.type'),
                    type: 'select',
                    options: [
                      { value: 'COOKIE', label: t('consent.cookies.typeCookie') },
                      { value: 'SCRIPT', label: t('consent.cookies.typeScript') },
                    ],
                  },
                  {
                    name: 'pattern',
                    label: t('consent.cookies.pattern'),
                    required: true,
                    maxLength: 512,
                    hint: t('consent.cookies.patternHelp'),
                  },
                  { name: 'description', label: t('consent.cookies.description'), maxLength: 500 },
                ]}
              />
            ) : null}

            {mayUpdate ? (
              <details>
                <summary className="cursor-pointer text-sm font-medium">
                  {t('consent.cookies.editCategory')}
                </summary>
                <div className="mt-3">
                  <ApiForm
                    path={`/api/v1/cookie-categories/${c.id}`}
                    method="PATCH"
                    testId={`edit-category-${c.key}`}
                    submit={t('consent.cookies.saveCategory')}
                    success={t('consent.cookies.saved')}
                    keepValues
                    fields={[
                      {
                        name: 'name',
                        label: t('consent.cookies.name'),
                        required: true,
                        minLength: 2,
                        maxLength: 120,
                        defaultValue: c.name,
                      },
                      {
                        name: 'description',
                        label: t('consent.cookies.description'),
                        required: true,
                        minLength: 2,
                        maxLength: 1000,
                        defaultValue: c.description,
                      },
                      ...(c.essential
                        ? []
                        : [
                            {
                              name: 'purpose_id',
                              label: t('consent.cookies.purpose'),
                              type: 'select' as const,
                              required: true,
                              options: purposeOptions.some((o) => o.value === c.purpose_id)
                                ? purposeOptions
                                : [
                                    ...(c.purpose_id
                                      ? [
                                          {
                                            value: c.purpose_id,
                                            label: t('consent.cookies.currentPurpose'),
                                          },
                                        ]
                                      : []),
                                    ...purposeOptions,
                                  ],
                              defaultValue: c.purpose_id ?? undefined,
                            },
                          ]),
                      {
                        name: 'display_order',
                        label: t('consent.cookies.order'),
                        type: 'number' as const,
                        defaultValue: String(c.display_order),
                      },
                    ]}
                  />
                </div>
              </details>
            ) : null}
          </CardContent>
        </Card>
      ))}

      <Card>
        <CardHeader>
          <CardTitle>{t('consent.cookies.previewTitle')}</CardTitle>
          <CardDescription>{t('consent.cookies.previewNote')}</CardDescription>
        </CardHeader>
        <CardContent>
          <pre
            className="overflow-x-auto rounded-md border bg-muted p-3 text-xs"
            data-testid="sdk-preview"
          >
            {JSON.stringify({ cookie_categories: preview }, null, 2)}
          </pre>
        </CardContent>
      </Card>
    </div>
  );
}
