import type { Schemas } from '@dpdp/shared-types';
import { esc, htmlDocument, metaTable, type ReportMeta } from './html.js';

const STATUS_WORDS: Record<string, string> = {
  UNKNOWN: 'Not assessed',
  GAP: 'Gap',
  PARTIAL: 'Partial',
  IN_REVIEW: 'In review',
  VERIFIED: 'Verified',
  FAILED: 'Failed',
  EXPIRED: 'Expired',
  APPLICABILITY_UNDETERMINED: 'Applicability not determined',
};

/** The readiness report: score and label, blockers, limitations, breakdowns, catalogue version. */
export function readinessHtml(
  r: Schemas['Readiness'],
  meta: ReportMeta,
  snapshotId: string | null,
): string {
  const blockers = r.blockers
    .map((b) =>
      b.kind === 'MANDATORY_CONTROL_OPEN'
        ? `<li><strong>${esc(b.control_code)}</strong> is mandatory and ${esc(
            (STATUS_WORDS[String(b.reason)] ?? String(b.reason)).toLowerCase(),
          )}.</li>`
        : `<li>${esc(b.count)} control(s) have an applicability that is not determined yet (unanswered questions).</li>`,
    )
    .join('');
  const grid = (head: string[], rows: string[][]) =>
    `<table class="grid"><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr>${rows
      .map((row) => `<tr>${row.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`)
      .join('')}</table>`;
  const body = `
<h1>Readiness report</h1>
<div class="label">${esc(r.label)}</div>
${metaTable(meta, [
  ['Catalogue', `${r.catalogue.framework_code} version ${r.catalogue.version}`],
  ['Calculated at (UTC)', r.computed_at],
  ['Stored snapshot', snapshotId ?? 'not stored'],
])}
<h2>Score</h2>
<div class="score">${esc(r.score_percent)}%</div>
<p>${esc(r.verified_count)} verified of ${esc(r.applicable_count)} applicable controls.
${esc(r.excluded_na_count)} control(s) approved as not applicable are left out.
Ready for final assessment: <strong>${r.ready_for_final_assessment ? 'yes' : 'no'}</strong>
(${esc(r.open_mandatory_count)} mandatory control(s) open).</p>
<h2>Blockers (${esc(r.blockers.length)})</h2>
${blockers ? `<ul>${blockers}</ul>` : '<p class="muted">Nothing is blocking.</p>'}
<h2>Limitations</h2>
<ul>${r.limitations.map((l) => `<li>${esc(l.message)}</li>`).join('')}</ul>
<h2>By status</h2>
${grid(
  ['Status', 'Controls'],
  Object.entries(r.breakdown.by_status).map(([s, n]) => [STATUS_WORDS[s] ?? s, String(n)]),
)}
<h2>By Rule 6 clause</h2>
${grid(
  ['Clause', 'Applicable', 'Verified', 'Open mandatory'],
  Object.entries(r.breakdown.by_rule6_clause).map(([k, v]) => [
    k,
    String(v.applicable),
    String(v.verified),
    String(v.open_mandatory),
  ]),
)}
<h2>By category</h2>
${grid(
  ['Category', 'Applicable', 'Verified', 'Open mandatory'],
  Object.entries(r.breakdown.by_category).map(([k, v]) => [
    k,
    String(v.applicable),
    String(v.verified),
    String(v.open_mandatory),
  ]),
)}
<p class="muted">${esc(r.label)}.</p>`;
  return htmlDocument('Readiness report', body);
}
