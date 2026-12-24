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
import { MarkdownPreview } from '@/components/documents/markdown-preview';
import { getT } from '@/i18n/server';
import { api } from '@/lib/api';
import { memberNames } from '@/lib/compliance';
import {
  DOC_STATUS_LABEL_KEY,
  DOC_STATUS_VARIANT,
  SCAN_LABEL_KEY,
  SOURCE_LABEL_KEY,
  VERSION_STATE_LABEL_KEY,
} from '@/lib/document-labels';
import { formatDate, formatDateTime } from '@/lib/format';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { AutoRefresh } from './auto-refresh';
import { ControlLinks } from './control-links';
import { DetailsForm } from './details-form';
import { DraftEditor } from './draft-editor';
import { ExportsPanel } from './exports-panel';
import { FilePanel } from './file-panel';
import { NewVersion } from './new-version';
import { WorkflowActions } from './workflow-actions';
import { failPage } from '@/lib/page-status';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.document') };
}

export default async function DocumentPage({ params }: { params: Promise<{ id: string }> }) {
  const { me, membership } = await requireWorkspace();
  const t = await getT();
  const { id } = await params;
  const [result, names] = await Promise.all([
    api<Schemas['DocumentDetail']>('GET', `/api/v1/documents/${encodeURIComponent(id)}`),
    memberNames(),
  ]);
  if (!result.data) {
    // Someone else's document, or one the role may not read: not found, revealing nothing.
    if (result.status === 404 || result.status === 403) notFound();
    failPage(result);
  }
  const d = result.data;
  const person = (userId: string | null) =>
    userId ? (names.get(userId) ?? t('common.aTeamMember')) : t('common.unassigned');
  const current = d.versions[0] ?? null;
  const archived = d.status === 'ARCHIVED';
  const mayUpdate = roleMay(membership.role, 'update', 'compliance') && !archived;
  const mayApprove = roleMay(membership.role, 'approve', 'compliance') && !archived;
  const mayExport = roleMay(membership.role, 'export', 'compliance');
  const isDraft = current?.state === 'DRAFT' && !current.submitted_at;
  const hasApproved = d.versions.some(
    (v) => v.state === 'APPROVED' || v.state === 'PUBLISHED' || v.state === 'SUPERSEDED',
  );
  const waiting =
    d.exports.some((e) => e.status === 'QUEUED' || e.status === 'RUNNING') ||
    (current?.file?.upload_completed === true && current.file.scan_status === 'PENDING');

  return (
    <div className="grid gap-6">
      <AutoRefresh active={waiting} />
      <div>
        <Link className="text-sm text-primary underline" href="/documents">
          {t('documents.back')}
        </Link>
        <h1 className="mt-1 text-2xl font-semibold" data-testid="document-heading">
          {d.title}
        </h1>
        <p className="flex flex-wrap items-center gap-2 pt-1 text-sm text-muted-foreground">
          <Badge variant={DOC_STATUS_VARIANT[d.status]} data-testid="document-status">
            {t(DOC_STATUS_LABEL_KEY[d.status])}
          </Badge>
          <span>{d.document_type}</span>
          <span>·</span>
          <span>
            {t(SOURCE_LABEL_KEY[d.source])}
            {d.template_code ? ` (${d.template_code})` : ''}
          </span>
          <span>·</span>
          <span>{t('documents.ownerLine', { name: person(d.owner_user_id) })}</span>
          {d.review_due_at ? (
            <>
              <span>·</span>
              <span>{t('documents.reviewLine', { date: formatDate(d.review_due_at) })}</span>
            </>
          ) : null}
        </p>
      </div>

      <Alert data-testid="link-disclaimer">{t('documents.linkNote')}</Alert>

      {mayUpdate ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('documents.details')}</CardTitle>
          </CardHeader>
          <CardContent>
            <DetailsForm
              documentId={d.id}
              title={d.title}
              ownerUserId={d.owner_user_id}
              reviewDueAt={d.review_due_at}
              members={[...names.entries()].map(([value, name]) => ({ id: value, name }))}
            />
          </CardContent>
        </Card>
      ) : null}

      {current ? (
        <Card>
          <CardHeader>
            <CardTitle>
              {t('documents.versionHeading', {
                n: current.version,
                state: t(VERSION_STATE_LABEL_KEY[current.state]),
              })}
            </CardTitle>
            <CardDescription>
              {current.kind === 'FILE' ? t('documents.fileHint') : t('documents.workflowHint')}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            {current.review_note && isDraft ? (
              <Alert variant="warning" data-testid="review-note">
                {t('documents.returnedWith', { note: current.review_note })}
              </Alert>
            ) : null}
            {current.kind === 'FILE' ? (
              <FilePanel documentId={d.id} version={current} mayUpload={mayUpdate && isDraft} />
            ) : null}
            {current.kind === 'CONTENT' && isDraft && d.draft && mayUpdate ? (
              <DraftEditor
                documentId={d.id}
                draft={d.draft}
                changeNote={current.change_note}
                effectiveAt={current.effective_at}
              />
            ) : null}
            <WorkflowActions
              documentId={d.id}
              version={current}
              meId={me.user.id}
              approverCount={d.approver_count}
              mayUpdate={mayUpdate}
              mayApprove={mayApprove}
              archived={archived}
            />
            {mayUpdate && !isDraft && current.state !== 'IN_REVIEW' ? (
              <NewVersion documentId={d.id} kind={current.kind} />
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {d.preview ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('documents.preview', { n: d.preview.version })}</CardTitle>
            <CardDescription>{t('documents.previewHint')}</CardDescription>
          </CardHeader>
          <CardContent>
            <MarkdownPreview blocks={d.preview.blocks} />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{t('documents.controls')}</CardTitle>
          <CardDescription>{t('documents.controlsHint')}</CardDescription>
        </CardHeader>
        <CardContent>
          <ControlLinks
            documentId={d.id}
            linked={d.controls}
            suggested={d.suggested_controls}
            mayEdit={mayUpdate}
          />
        </CardContent>
      </Card>

      {d.source === 'TEMPLATE' ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('documents.exports')}</CardTitle>
            <CardDescription>{t('documents.exportsHint')}</CardDescription>
          </CardHeader>
          <CardContent>
            <ExportsPanel
              documentId={d.id}
              exports={d.exports}
              mayRequest={mayExport && hasApproved}
              hasApproved={hasApproved}
            />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{t('documents.history')}</CardTitle>
          <CardDescription>{t('documents.historyHint')}</CardDescription>
        </CardHeader>
        <CardContent>
          <Table data-testid="version-history">
            <TableHeader>
              <TableRow>
                <TableHead>{t('documents.col.version')}</TableHead>
                <TableHead>{t('documents.col.status')}</TableHead>
                <TableHead>{t('documents.col.created')}</TableHead>
                <TableHead>{t('documents.col.approved')}</TableHead>
                <TableHead>{t('documents.col.published')}</TableHead>
                <TableHead>{t('documents.col.note')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {d.versions.map((v) => (
                <TableRow key={v.id}>
                  <TableCell>
                    {t('documents.versionNo', { n: v.version })}
                    {v.template_version ? (
                      <div className="text-xs text-muted-foreground">
                        {t('documents.fromTemplateVersion', { n: v.template_version })}
                      </div>
                    ) : null}
                    {v.file ? (
                      <div className="text-xs text-muted-foreground">
                        {v.file.file_name} · {t(SCAN_LABEL_KEY[v.file.scan_status])}
                      </div>
                    ) : null}
                  </TableCell>
                  <TableCell>{t(VERSION_STATE_LABEL_KEY[v.state])}</TableCell>
                  <TableCell>
                    {formatDateTime(v.created_at)}
                    <div className="text-xs text-muted-foreground">{person(v.created_by_id)}</div>
                  </TableCell>
                  <TableCell>
                    {v.approved_at ? (
                      <>
                        {formatDateTime(v.approved_at)}
                        <div className="text-xs text-muted-foreground">
                          {person(v.approved_by_id)}
                          {v.self_approved ? (
                            <span data-testid="self-approved">
                              {' '}
                              · {t('documents.selfApproved')}
                            </span>
                          ) : null}
                        </div>
                      </>
                    ) : (
                      '—'
                    )}
                  </TableCell>
                  <TableCell>
                    {v.published_at ? (
                      <>
                        {formatDateTime(v.published_at)}
                        <div className="text-xs text-muted-foreground">
                          {person(v.published_by_id)}
                        </div>
                      </>
                    ) : (
                      '—'
                    )}
                  </TableCell>
                  <TableCell className="max-w-xs text-xs">
                    {v.change_note ?? ''}
                    {v.content_hash && v.approved_at ? (
                      <div className="font-mono text-muted-foreground" title={v.content_hash}>
                        {t('documents.hash', { hash: v.content_hash.slice(0, 12) })}
                      </div>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
