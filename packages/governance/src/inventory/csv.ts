/**
 * M17 CSV import: parsing and per-row validation. Pure: no database. Name lookups (department,
 * owner, category, vendor, data elements) happen in the service, which adds its own error codes.
 *
 * The error report holds ROW NUMBERS, COLUMN NAMES and CODES only, never cell values, so a
 * report can be logged or stored without carrying personal data.
 */
import { DATA_ASSET_TYPES } from './schemas.js';

export const IMPORT_LIMITS = Object.freeze({ maxRows: 1000, maxColumns: 20, maxBytes: 1_000_000 });

export const IMPORT_COLUMNS = [
  'name',
  'asset_type',
  'description',
  'source',
  'department',
  'owner_email',
  'category',
  'hosting_vendor',
  'storage_location',
  'hosting_country_code',
  'safeguards',
  'data_elements',
] as const;
export type ImportColumn = (typeof IMPORT_COLUMNS)[number];

const REQUIRED: readonly ImportColumn[] = ['name', 'asset_type'];

export interface ImportError {
  /** Line number in the file. The header is line 1. 0 = the file as a whole. */
  row: number;
  column: string | null;
  code: string;
}

export interface ImportRow {
  row: number;
  name: string;
  assetType: (typeof DATA_ASSET_TYPES)[number];
  description: string | null;
  source: string | null;
  department: string | null;
  ownerEmail: string | null;
  category: string | null;
  hostingVendor: string | null;
  storageLocation: string | null;
  hostingCountryCode: string | null;
  safeguards: string | null;
  dataElements: string[];
}

export type ParsedImport = { ok: true; rows: ImportRow[] } | { ok: false; errors: ImportError[] };

/** RFC 4180 parser: quoted fields, doubled quotes, CRLF/LF, optional UTF-8 BOM. */
export function parseCsv(input: string): string[][] | null {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += c;
      i += 1;
      continue;
    }
    if (c === '"' && field === '') {
      inQuotes = true;
      i += 1;
    } else if (c === ',') {
      row.push(field);
      field = '';
      i += 1;
    } else if (c === '\r' || c === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += c === '\r' && text[i + 1] === '\n' ? 2 : 1;
    } else {
      field += c;
      i += 1;
    }
  }
  if (inQuotes) return null; // unterminated quote
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

const clean = (v: string | undefined): string | null => {
  const t = v?.trim();
  return t ? t : null;
};

export function parseInventoryCsv(csv: string): ParsedImport {
  if (Buffer.byteLength(csv, 'utf8') > IMPORT_LIMITS.maxBytes) {
    return { ok: false, errors: [{ row: 0, column: null, code: 'file_too_large' }] };
  }
  const table = parseCsv(csv);
  if (!table) return { ok: false, errors: [{ row: 0, column: null, code: 'malformed_csv' }] };
  const [header, ...body] = table.filter((r) => !(r.length === 1 && r[0] === ''));
  if (!header) return { ok: false, errors: [{ row: 0, column: null, code: 'empty_file' }] };
  if (body.length === 0) return { ok: false, errors: [{ row: 0, column: null, code: 'no_rows' }] };
  if (body.length > IMPORT_LIMITS.maxRows) {
    return { ok: false, errors: [{ row: 0, column: null, code: 'too_many_rows' }] };
  }
  if (header.length > IMPORT_LIMITS.maxColumns) {
    return { ok: false, errors: [{ row: 1, column: null, code: 'too_many_columns' }] };
  }

  const errors: ImportError[] = [];
  const names = header.map((h) => h.trim().toLowerCase());
  const index = new Map<ImportColumn, number>();
  names.forEach((n, col) => {
    if (!(IMPORT_COLUMNS as readonly string[]).includes(n)) {
      errors.push({ row: 1, column: n.slice(0, 40), code: 'unknown_column' });
    } else if (index.has(n as ImportColumn)) {
      errors.push({ row: 1, column: n, code: 'duplicate_column' });
    } else {
      index.set(n as ImportColumn, col);
    }
  });
  for (const required of REQUIRED) {
    if (!index.has(required)) errors.push({ row: 1, column: required, code: 'missing_column' });
  }
  if (errors.length > 0) return { ok: false, errors };

  const rows: ImportRow[] = [];
  const seen = new Map<string, number>();
  body.forEach((cells, i) => {
    const line = i + 2; // header is line 1
    const get = (c: ImportColumn) => clean(cells[index.get(c) ?? -1]);
    if (cells.length > header.length) {
      errors.push({ row: line, column: null, code: 'too_many_cells' });
      return;
    }
    const name = get('name');
    const assetType = get('asset_type')?.toUpperCase() ?? null;
    if (!name) errors.push({ row: line, column: 'name', code: 'required' });
    else if (name.length > 200) errors.push({ row: line, column: 'name', code: 'too_long' });
    else {
      const key = name.toLowerCase();
      if (seen.has(key)) errors.push({ row: line, column: 'name', code: 'duplicate_name' });
      else seen.set(key, line);
    }
    if (!assetType) errors.push({ row: line, column: 'asset_type', code: 'required' });
    else if (!(DATA_ASSET_TYPES as readonly string[]).includes(assetType)) {
      errors.push({ row: line, column: 'asset_type', code: 'invalid_value' });
    }
    const country = get('hosting_country_code')?.toUpperCase() ?? null;
    if (country && !/^[A-Z]{2}$/.test(country)) {
      errors.push({ row: line, column: 'hosting_country_code', code: 'invalid_value' });
    }
    for (const [col, max] of [
      ['description', 2000],
      ['safeguards', 2000],
      ['source', 200],
      ['storage_location', 200],
    ] as const) {
      if ((get(col)?.length ?? 0) > max) errors.push({ row: line, column: col, code: 'too_long' });
    }
    const email = get('owner_email');
    if (email && !/^[^\s@]+@[^\s@]+$/.test(email)) {
      errors.push({ row: line, column: 'owner_email', code: 'invalid_value' });
    }
    const elements = (get('data_elements') ?? '')
      .split(';')
      .map((e) => e.trim())
      .filter(Boolean);
    if (elements.length > 200)
      errors.push({ row: line, column: 'data_elements', code: 'too_many' });

    if (name && assetType && (DATA_ASSET_TYPES as readonly string[]).includes(assetType)) {
      rows.push({
        row: line,
        name,
        assetType: assetType as ImportRow['assetType'],
        description: get('description'),
        source: get('source'),
        department: get('department'),
        ownerEmail: email?.toLowerCase() ?? null,
        category: get('category'),
        hostingVendor: get('hosting_vendor'),
        storageLocation: get('storage_location'),
        hostingCountryCode: country,
        safeguards: get('safeguards'),
        dataElements: [...new Set(elements)],
      });
    }
  });
  return errors.length > 0 ? { ok: false, errors } : { ok: true, rows };
}
