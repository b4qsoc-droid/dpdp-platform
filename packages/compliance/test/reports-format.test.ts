import { describe, expect, it } from 'vitest';
import { csvCell, csvLine, toCsv } from '../src/reports/csv.js';
import { esc, htmlDocument, metaTable } from '../src/reports/html.js';

describe('CSV writer', () => {
  it('quotes commas, quotes and line breaks, and doubles quotes', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"');
    expect(csvCell('plain')).toBe('plain');
  });
  it('writes null, undefined, numbers and booleans plainly', () => {
    expect(csvLine([null, undefined, 3, 0, true, false])).toBe(',,3,0,true,false');
    expect(csvCell(Number.NaN)).toBe('');
  });
  it.each(['=1+1', '+cmd', '-2', '@SUM(A1)', '\tx', '\rx'])(
    'neutralises the spreadsheet formula %j with a leading quote',
    (value) => {
      expect(csvCell(value).replace(/^"/, '').startsWith("'")).toBe(true);
    },
  );
  it('does not touch a number or a value that merely contains an operator later on', () => {
    expect(csvCell(-5)).toBe('-5');
    expect(csvCell('a=b')).toBe('a=b');
  });
  it('starts with a byte-order mark and ends every line with CRLF', () => {
    const csv = toCsv([
      ['h1', 'h2'],
      ['1', '2'],
    ]);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv.slice(1)).toBe('h1,h2\r\n1,2\r\n');
  });
});

describe('report HTML', () => {
  it('escapes every character that could open markup', () => {
    expect(esc(`<script>alert("x")</script>&'`)).toBe(
      '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&amp;&#39;',
    );
    expect(esc(null)).toBe('');
  });
  it('a hostile workspace name never becomes markup in the page', () => {
    const html = htmlDocument(
      'Report',
      metaTable({
        workspaceName: '<img src=x onerror=alert(1)>',
        generatedAt: new Date('2026-12-18T10:00:00.000Z'),
        catalogue: 'TEST version 1',
      }),
    );
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('2026-12-18T10:00:00.000Z');
    expect(html).toContain("default-src 'none'");
  });
});
