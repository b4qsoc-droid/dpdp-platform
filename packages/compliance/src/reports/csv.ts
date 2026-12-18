/**
 * CSV writer for exports. Two rules beyond RFC 4180:
 *   - spreadsheet formula injection: a text cell that starts with = + - @ tab or CR is prefixed with a
 *     single quote, so Excel/Sheets show it as text and never run it (OWASP "CSV injection");
 *   - the file starts with a UTF-8 byte-order mark so Excel reads non-ASCII text correctly.
 * Lines end with CRLF.
 */
export type CsvCell = string | number | boolean | null | undefined;

const TRIGGERS = new Set(['=', '+', '-', '@', '\t', '\r']);

export function csvCell(value: CsvCell): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  let text = value;
  if (text.length > 0 && TRIGGERS.has(text[0]!)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export const csvLine = (cells: readonly CsvCell[]): string => cells.map(csvCell).join(',');

export function toCsv(lines: readonly (readonly CsvCell[])[]): string {
  return `\uFEFF${lines.map((l) => `${csvLine(l)}\r\n`).join('')}`;
}
