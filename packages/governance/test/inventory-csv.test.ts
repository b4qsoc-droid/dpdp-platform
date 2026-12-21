import { describe, expect, it } from 'vitest';
import { IMPORT_LIMITS, parseCsv, parseInventoryCsv } from '../src/index.js';

describe('parseCsv', () => {
  it('handles quotes, doubled quotes, commas, newlines in fields, CRLF and a BOM', () => {
    const text = '﻿a,b\r\n"x, y","say ""hi"""\r\n"line1\nline2",z';
    expect(parseCsv(text)).toEqual([
      ['a', 'b'],
      ['x, y', 'say "hi"'],
      ['line1\nline2', 'z'],
    ]);
  });

  it('rejects an unterminated quote', () => {
    expect(parseCsv('a,b\n"oops,1')).toBeNull();
  });
});

const header = 'name,asset_type,owner_email,category,data_elements,hosting_country_code';

describe('parseInventoryCsv', () => {
  it('maps a valid file to rows', () => {
    const r = parseInventoryCsv(
      `${header}\nCRM,saas_service,Owner@Example.invalid,Financial,Email; Phone ;Email,in\nHR drive,FILE_STORE,,,,`,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows).toHaveLength(2);
    expect(r.rows[0]).toMatchObject({
      row: 2,
      name: 'CRM',
      assetType: 'SAAS_SERVICE',
      ownerEmail: 'owner@example.invalid',
      category: 'Financial',
      dataElements: ['Email', 'Phone'],
      hostingCountryCode: 'IN',
    });
    expect(r.rows[1]).toMatchObject({ row: 3, ownerEmail: null, dataElements: [] });
  });

  it('reports row, column and code for every bad row, never a cell value', () => {
    const r = parseInventoryCsv(
      `${header}\n,APPLICATION,,,,\nBad type,SPREADSHEET,,,,\nCRM,APPLICATION,not-an-email,,,india\nCRM,DATABASE,,,,`,
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toEqual(
      expect.arrayContaining([
        { row: 2, column: 'name', code: 'required' },
        { row: 3, column: 'asset_type', code: 'invalid_value' },
        { row: 4, column: 'owner_email', code: 'invalid_value' },
        { row: 4, column: 'hosting_country_code', code: 'invalid_value' },
        { row: 5, column: 'name', code: 'duplicate_name' },
      ]),
    );
    expect(JSON.stringify(r.errors)).not.toMatch(/not-an-email|SPREADSHEET|india/);
  });

  it('rejects unknown, duplicate and missing header columns', () => {
    expect(parseInventoryCsv('name,asset_type,secret\nA,OTHER,x')).toMatchObject({
      ok: false,
      errors: [{ row: 1, column: 'secret', code: 'unknown_column' }],
    });
    expect(parseInventoryCsv('name,name,asset_type\nA,A,OTHER')).toMatchObject({
      ok: false,
      errors: [{ code: 'duplicate_column' }],
    });
    expect(parseInventoryCsv('name\nA')).toMatchObject({
      ok: false,
      errors: [{ row: 1, column: 'asset_type', code: 'missing_column' }],
    });
  });

  it('rejects empty files, header-only files, malformed files and oversize input', () => {
    expect(parseInventoryCsv('')).toMatchObject({ ok: false, errors: [{ code: 'empty_file' }] });
    expect(parseInventoryCsv('name,asset_type\n')).toMatchObject({
      ok: false,
      errors: [{ code: 'no_rows' }],
    });
    expect(parseInventoryCsv('name,asset_type\n"A,OTHER')).toMatchObject({
      ok: false,
      errors: [{ code: 'malformed_csv' }],
    });
    const many =
      'name,asset_type\n' +
      Array.from({ length: IMPORT_LIMITS.maxRows + 1 }, (_, i) => `A${i},OTHER`).join('\n');
    expect(parseInventoryCsv(many)).toMatchObject({
      ok: false,
      errors: [{ code: 'too_many_rows' }],
    });
  });
});
