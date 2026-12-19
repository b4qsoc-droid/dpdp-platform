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
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AccessDenied } from '@/components/access-denied';
import { getT } from '@/i18n/server';
import { api } from '@/lib/api';
import {
  ANSWER_TYPE_LABEL_KEY,
  CATALOGUE_STATUS_LABEL_KEY,
  CATALOGUE_STATUS_VARIANT,
  EVIDENCE_TYPE_LABEL_KEY,
} from '@/lib/catalogue-labels';
import { formatDateTime } from '@/lib/format';
import { requireStaff } from '@/lib/session';
import { VersionActions } from './version-actions';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.catalogueVersion') };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Content = Schemas['CatalogueVersionContent'];
type Rule = NonNullable<Content['controls'][number]['applies_when']>;
type Condition = NonNullable<Rule['all_of']>[number];
type T = Awaited<ReturnType<typeof getT>>;

/** A compared value exactly as the catalogue states it: strings as written, the rest as JSON. */
const shownValue = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));

function conditionText(t: T, c: Condition): string {
  if (c.in !== undefined) {
    return t('catalogues.rule.in', {
      question: c.question,
      values: c.in.map(shownValue).join(', '),
    });
  }
  if (c.includes !== undefined) {
    return t('catalogues.rule.includes', { question: c.question, value: shownValue(c.includes) });
  }
  return t('catalogues.rule.equals', { question: c.question, value: shownValue(c.equals) });
}

/** The applicability rule in words. Question keys stay as keys: the questions table names them. */
function RuleView({ t, rule }: { t: T; rule: Rule | null }) {
  if (!rule) return <span>{t('catalogues.rule.always')}</span>;
  const groups: Array<[string, Condition[]]> = [];
  if (rule.all_of?.length) groups.push([t('catalogues.rule.allOf'), rule.all_of]);
  if (rule.any_of?.length) groups.push([t('catalogues.rule.anyOf'), rule.any_of]);
  return (
    <div className="grid gap-1">
      {groups.map(([label, conditions]) => (
        <div key={label}>
          <span className="font-medium">{label}</span>
          <ul className="list-disc pl-5 font-mono text-xs">
            {conditions.map((c, n) => (
              <li key={n}>{conditionText(t, c)}</li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/**
 * One catalogue version for review: its metadata, counts and everything it holds, exactly as imported.
 * A draft can be published (with the GRC owner's approval confirmed) or discarded; an approved version
 * is immutable and can only be retired.
 */
export default async function CatalogueVersionPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const me = await requireStaff();
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const result = await api<Content>('GET', `/api/v1/admin/catalogue/versions/${id}/content`);
  if (result.status === 404) notFound();
  const t = await getT();
  if (!result.data) {
    if (result.status === 403) return <AccessDenied what={t('catalogues.theConsole')} />;
    return <Alert variant="warning">{t('catalogues.loadFailed')}</Alert>;
  }
  const { version: v, questions, requirements, controls } = result.data;
  const mayManage = me.platform_role === 'SUPER_ADMIN';
  const counts: Array<[string, string, number]> = [
    ['questions', t('catalogues.count.questions'), v.counts.questions],
    ['requirements', t('catalogues.count.requirements'), v.counts.requirements],
    ['controls', t('catalogues.count.controls'), v.counts.controls],
    ['rules', t('catalogues.count.rules'), controls.filter((c) => c.applies_when !== null).length],
    ['mandatory', t('catalogues.count.mandatory'), controls.filter((c) => c.is_mandatory).length],
  ];

  return (
    <div className="grid gap-6">
      <div>
        <Link className="text-sm text-primary underline" href="/admin/catalogues">
          {t('catalogues.all')}
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold" data-testid="catalogue-heading">
            <span className="font-mono">{v.framework_code}</span> · {v.framework_name} ·{' '}
            <span className="font-mono">{v.version}</span>
          </h1>
          <Badge variant={CATALOGUE_STATUS_VARIANT[v.status]} data-testid="catalogue-status">
            {t(CATALOGUE_STATUS_LABEL_KEY[v.status])}
          </Badge>
        </div>
      </div>

      {v.status === 'DRAFT' ? (
        <Alert variant="info" data-testid="catalogue-state-note">
          {t('catalogues.draftNote')}
        </Alert>
      ) : v.status === 'APPROVED' ? (
        <Alert variant="success" data-testid="catalogue-state-note">
          {t('catalogues.immutableNote')}
        </Alert>
      ) : (
        <Alert variant="warning" data-testid="catalogue-state-note">
          {t('catalogues.retiredNote')}
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle>{t('catalogues.details')}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 text-sm">
          <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[12rem_1fr]">
            <dt className="text-muted-foreground">{t('catalogues.legalSourceNote')}</dt>
            <dd className="whitespace-pre-wrap">{v.legal_source_note}</dd>
            <dt className="text-muted-foreground">{t('catalogues.col.imported')}</dt>
            <dd>{formatDateTime(v.created_at)}</dd>
            <dt className="text-muted-foreground">{t('catalogues.col.effective')}</dt>
            <dd>{formatDateTime(v.effective_at)}</dd>
            <dt className="text-muted-foreground">{t('catalogues.col.approved')}</dt>
            <dd data-testid="catalogue-approval">
              {v.approved_at
                ? t('catalogues.approvedBy', {
                    date: formatDateTime(v.approved_at),
                    who: v.approved_by?.email ?? t('catalogues.approverUnknown'),
                  })
                : '–'}
            </dd>
          </dl>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5" data-testid="catalogue-counts">
            {counts.map(([key, label, n]) => (
              <div key={key} className="rounded-md border p-3">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="text-xl font-semibold" data-testid={`count-${key}`}>
                  {n}
                </dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>

      {mayManage ? (
        <VersionActions versionId={v.id} status={v.status} />
      ) : (
        <p className="text-sm text-muted-foreground" data-testid="catalogues-read-only">
          {t('catalogues.readOnly')}
        </p>
      )}

      <Card>
        <CardHeader>
          <CardTitle>{t('catalogues.questions')}</CardTitle>
          <CardDescription>{t('catalogues.questionsHint')}</CardDescription>
        </CardHeader>
        <CardContent className="p-2">
          {questions.length === 0 ? (
            <p className="p-2 text-sm text-muted-foreground">{t('catalogues.noQuestions')}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('catalogues.col.key')}</TableHead>
                  <TableHead>{t('catalogues.col.question')}</TableHead>
                  <TableHead>{t('catalogues.col.answerType')}</TableHead>
                  <TableHead>{t('catalogues.col.options')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody data-testid="question-rows">
                {questions.map((q) => (
                  <TableRow key={q.key}>
                    <TableCell className="font-mono text-xs">{q.key}</TableCell>
                    <TableCell>
                      <div className="whitespace-pre-wrap">{q.text}</div>
                      {q.help_text ? (
                        <div className="whitespace-pre-wrap text-xs text-muted-foreground">
                          {q.help_text}
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-xs">
                      {t(ANSWER_TYPE_LABEL_KEY[q.answer_type])}
                    </TableCell>
                    <TableCell className="text-xs">
                      {q.options?.length ? (
                        <ul>
                          {q.options.map((o) => (
                            <li key={o.value}>
                              <span className="font-mono">{o.value}</span>: {o.label}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        '–'
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('catalogues.requirements')}</CardTitle>
        </CardHeader>
        <CardContent className="p-2">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('catalogues.col.reference')}</TableHead>
                <TableHead>{t('catalogues.col.requirement')}</TableHead>
                <TableHead>{t('catalogues.col.citation')}</TableHead>
                <TableHead>{t('catalogues.col.effective')}</TableHead>
                <TableHead>{t('catalogues.col.mandatory')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody data-testid="requirement-rows">
              {requirements.map((r) => (
                <TableRow key={r.reference}>
                  <TableCell className="font-mono text-xs">{r.reference}</TableCell>
                  <TableCell>
                    <div className="font-medium">{r.title}</div>
                    <div className="whitespace-pre-wrap text-xs text-muted-foreground">
                      {r.summary}
                    </div>
                  </TableCell>
                  <TableCell className="text-xs">{r.source_citation}</TableCell>
                  <TableCell className="text-xs">{formatDateTime(r.effective_at)}</TableCell>
                  <TableCell className="text-xs">
                    {r.is_mandatory ? t('common.yes') : t('common.no')}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('catalogues.controls')}</CardTitle>
          <CardDescription>{t('catalogues.controlsHint')}</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="grid gap-3" data-testid="control-list">
            {controls.map((c) => (
              <li
                key={c.code}
                className="grid gap-2 rounded-md border p-3 text-sm"
                data-testid={`catalogue-control-${c.code}`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono font-medium">{c.code}</span>
                  <span className="font-medium">{c.title}</span>
                  <Badge variant="outline">{c.category}</Badge>
                  <Badge variant={c.is_mandatory ? 'secondary' : 'outline'}>
                    {c.is_mandatory ? t('catalogues.mandatory') : t('catalogues.optional')}
                  </Badge>
                  {c.rule6_clause ? (
                    <Badge variant="outline">
                      {t('catalogues.rule6', { clause: c.rule6_clause })}
                    </Badge>
                  ) : null}
                </div>
                <p className="whitespace-pre-wrap text-muted-foreground">{c.description}</p>
                <dl className="grid gap-x-6 gap-y-1 text-xs sm:grid-cols-[10rem_1fr]">
                  <dt className="text-muted-foreground">{t('catalogues.satisfies')}</dt>
                  <dd className="font-mono">{c.requirements.join(', ')}</dd>
                  <dt className="text-muted-foreground">{t('catalogues.evidence')}</dt>
                  <dd>
                    <ul>
                      {c.evidence_criteria.map((e, n) => (
                        <li key={n}>
                          {e.criterion} ({t(EVIDENCE_TYPE_LABEL_KEY[e.evidence_type])})
                        </li>
                      ))}
                    </ul>
                  </dd>
                  {c.review_interval_days ? (
                    <>
                      <dt className="text-muted-foreground">{t('catalogues.reviewInterval')}</dt>
                      <dd>{t('catalogues.days', { n: c.review_interval_days })}</dd>
                    </>
                  ) : null}
                  <dt className="text-muted-foreground">{t('catalogues.appliesWhen')}</dt>
                  <dd data-testid="control-rule">
                    <RuleView t={t} rule={c.applies_when} />
                  </dd>
                </dl>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
