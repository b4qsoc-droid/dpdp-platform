/**
 * Document exports (M28), built inside the reports worker's first transaction.
 *
 *   Markdown: exactly the approved text, so the file's SHA-256 equals the version's content_hash.
 *   PDF:      the approved text rendered from the same Markdown tree (every run escaped), followed by a
 *             "Document record" table: workspace, document, version, approval and publication, content
 *             hash, generation time. JavaScript is off and the network blocked when it is rendered.
 *
 * Only approved versions are exported (the request checks it; this checks it again, since the version is
 * read here under RLS). The export says nothing about whether any control is met.
 */
import type { Prisma, TenantDb } from '@dpdp/database';
import type { Scope } from '../common.js';
import { ComplianceError } from '../errors.js';
import type { BuiltReport } from '../reports/build.js';
import { esc, htmlDocument } from '../reports/html.js';
import { JOB_KIND_INFO, type DocumentExportKind } from '../reports/types.js';
import { markdownToHtml } from './markdown.js';

export const DOCUMENT_EXPORT_LIMITATION =
  'A document export shows the approved text. It is not evidence that any control is met.';

/** `Data Retention Policy` -> `data-retention-policy`; never empty, at most 60 characters. */
export const fileSlug = (title: string): string =>
  title
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '') || 'document';

export async function buildDocumentExport(
  db: TenantDb,
  scope: Scope,
  parameters: Prisma.JsonValue,
  kind: DocumentExportKind,
  workspaceName: string,
): Promise<BuiltReport & { fileName: string }> {
  const p = (parameters ?? {}) as { document_id?: unknown; version?: unknown };
  if (typeof p.document_id !== 'string' || typeof p.version !== 'number') {
    throw new ComplianceError(
      'validation',
      'invalid_parameters',
      'The export parameters are invalid',
    );
  }
  const v = await db.documentVersion.findFirst({
    where: { tenantId: scope.tenantId, documentId: p.document_id, version: p.version },
    select: {
      version: true,
      content: true,
      contentHash: true,
      approvedAt: true,
      selfApproved: true,
      publishedAt: true,
      document: { select: { title: true } },
    },
  });
  const body = (v?.content as { body?: unknown } | null)?.body;
  if (!v || !v.approvedAt || typeof body !== 'string') {
    throw new ComplianceError('conflict', 'no_approved_version', 'The version is not approved');
  }
  const ext = JOB_KIND_INFO[kind].extension;
  const fileName = `${fileSlug(v.document.title)}-v${v.version}.${ext}`;
  if (kind === 'DOCUMENT_MARKDOWN') {
    return {
      content: { kind: 'text', text: body },
      limitations: DOCUMENT_EXPORT_LIMITATION,
      fileName,
    };
  }
  const record: [string, string][] = [
    ['Workspace', workspaceName],
    ['Document', v.document.title],
    ['Version', String(v.version)],
    ['Approved at (UTC)', v.approvedAt.toISOString()],
    ['Approved by the submitter (one-approver workspace)', v.selfApproved ? 'yes' : 'no'],
    ['Published at (UTC)', v.publishedAt ? v.publishedAt.toISOString() : 'not published'],
    ['Content SHA-256', v.contentHash],
    ['Generated at (UTC)', scope.now.toISOString()],
  ];
  const html = htmlDocument(
    v.document.title,
    `<article>${markdownToHtml(body)}</article>
<h2>Document record</h2>
<table class="meta">${record.map(([k, val]) => `<tr><th>${esc(k)}</th><td>${esc(val)}</td></tr>`).join('')}</table>
<p class="muted">${esc(DOCUMENT_EXPORT_LIMITATION)}</p>`,
  );
  return { content: { kind: 'html', html }, limitations: DOCUMENT_EXPORT_LIMITATION, fileName };
}
