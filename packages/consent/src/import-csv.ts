/** Legacy consent CSV: parsing and row validation. Pure functions, no database, no logging. */
import { z } from 'zod';

export const IMPORT_COLUMNS = [
  'subject_ref',
  'ref_type',
  'purpose_key',
  'purpose_version',
  'decision',
  'occurred_at',
] as const;
export const MAX_IMPORT_ROWS = 10_000;
/** Listed errors are capped so a bad file cannot make an unbounded report. */
export const MAX_REPORTED_ERRORS = 1_000;

export class CsvError extends Error {
  constructor(readonly code: 'bad_header' | 'too_many_rows' | 'unterminated_quote' | 'empty') {
    super(code);
  }
}

/** RFC 4180 subset: quoted fields, doubled quotes, CRLF or LF, optional BOM. Blank lines are skipped. */
function parseRecords(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (quoted) throw new CsvError('unterminated_quote');
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0]!.trim() === ''));
}

/** Header check plus the row limit. Returns the data rows (header removed). */
export function parseImportCsv(text: string): string[][] {
  const records = parseRecords(text);
  const header = records[0];
  if (!header) throw new CsvError('empty');
  if (
    header.length !== IMPORT_COLUMNS.length ||
    !header.every((h, i) => h.trim().toLowerCase() === IMPORT_COLUMNS[i])
  ) {
    throw new CsvError('bad_header');
  }
  const rows = records.slice(1);
  if (rows.length > MAX_IMPORT_ROWS) throw new CsvError('too_many_rows');
  return rows;
}

export type ImportErrorCode =
  | 'BAD_COLUMN_COUNT'
  | 'BAD_SUBJECT_REF'
  | 'RESERVED_SUBJECT_REF'
  | 'BAD_REF_TYPE'
  | 'UNKNOWN_PURPOSE'
  | 'UNKNOWN_PURPOSE_VERSION'
  | 'PURPOSE_VERSION_NOT_APPROVED'
  | 'BAD_DECISION'
  | 'BAD_OCCURRED_AT'
  | 'OCCURRED_AT_IN_FUTURE'
  | 'DUPLICATE_ROW';

export interface PurposeCatalog {
  /** purpose key -> purpose id and its versions by number. */
  get(
    key: string,
  ): { id: string; versions: ReadonlyMap<number, { id: string; status: string }> } | undefined;
}

export interface ValidRow {
  /** 1 = first data row. */
  row: number;
  subjectRef: string;
  refType: string;
  purposeId: string;
  purposeVersionId: string;
  decision: 'GRANTED' | 'DECLINED' | 'WITHDRAWN';
  occurredAt: Date;
}

const REF_TYPE = /^[A-Z][A-Z0-9_]{1,31}$/;
const DECISIONS = new Set(['GRANTED', 'DECLINED', 'WITHDRAWN']);
const isoDateTime = z.iso.datetime({ offset: true });
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

export function validateImportRows(
  rows: readonly string[][],
  catalog: PurposeCatalog,
  now = Date.now(),
): { valid: ValidRow[]; errors: { row: number; code: ImportErrorCode }[] } {
  const valid: ValidRow[] = [];
  const errors: { row: number; code: ImportErrorCode }[] = [];
  const seen = new Set<string>();
  rows.forEach((cells, index) => {
    const row = index + 1;
    const fail = (code: ImportErrorCode) => void errors.push({ row, code });
    if (cells.length !== IMPORT_COLUMNS.length) return fail('BAD_COLUMN_COUNT');
    const [subjectRef, refType, purposeKey, version, decision, occurredAt] = cells.map((c) =>
      c.trim(),
    ) as [string, string, string, string, string, string];
    if (subjectRef.length < 1 || subjectRef.length > 256) return fail('BAD_SUBJECT_REF');
    if (subjectRef.startsWith('anon_')) return fail('RESERVED_SUBJECT_REF');
    if (!REF_TYPE.test(refType)) return fail('BAD_REF_TYPE');
    const purpose = catalog.get(purposeKey);
    if (!purpose) return fail('UNKNOWN_PURPOSE');
    const versionNo = /^[1-9]\d{0,5}$/.test(version) ? Number(version) : null;
    const pv = versionNo === null ? undefined : purpose.versions.get(versionNo);
    if (!pv) return fail('UNKNOWN_PURPOSE_VERSION');
    if (pv.status !== 'APPROVED') return fail('PURPOSE_VERSION_NOT_APPROVED');
    if (!DECISIONS.has(decision)) return fail('BAD_DECISION');
    if (!isoDateTime.safeParse(occurredAt).success) return fail('BAD_OCCURRED_AT');
    const at = new Date(occurredAt);
    if (at.getTime() > now + MAX_CLOCK_SKEW_MS) return fail('OCCURRED_AT_IN_FUTURE');
    const dedupe = `${refType}\u0000${subjectRef}\u0000${purposeKey}\u0000${at.getTime()}`;
    if (seen.has(dedupe)) return fail('DUPLICATE_ROW');
    seen.add(dedupe);
    valid.push({
      row,
      subjectRef,
      refType,
      purposeId: purpose.id,
      purposeVersionId: pv.id,
      decision: decision as ValidRow['decision'],
      occurredAt: at,
    });
  });
  return { valid, errors };
}
