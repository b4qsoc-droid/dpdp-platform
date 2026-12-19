/**
 * M28 pure functions: placeholder filling, template import parsing, Markdown rendering and the document
 * export. Synthetic text only ("TEST-TEMPLATE-1"); none of it is policy or legal text.
 */
import { describe, expect, it } from 'vitest';
import {
  TemplateFormatError,
  fillPlaceholders,
  markdownToHtml,
  markersIn,
  parseMarkdown,
  parseTemplateImport,
  recordPlaceholdersIn,
  sha256Hex,
  unfilledContent,
} from '../src/index.js';

const base = {
  code: 'TEST-TEMPLATE-1',
  title: 'TEST-TEMPLATE-1',
  category: 'TEST_CATEGORY',
};

describe('placeholders', () => {
  const text =
    'A {{organisation_name}} B {{ responsible_owner }} C {{scope}} D {{version}} E {{unknown_x}}';

  it('fills only the supported placeholders that have a value, and leaves the rest as written', () => {
    const out = fillPlaceholders(text, { organisation_name: 'TEST Org', scope: 'TEST scope' });
    expect(out).toBe(
      'A TEST Org B {{ responsible_owner }} C TEST scope D {{version}} E {{unknown_x}}',
    );
  });

  it('does not interpret a value as another placeholder or a regex replacement pattern', () => {
    const out = fillPlaceholders('{{scope}} {{references}}', {
      scope: '{{references}} $& $1',
      references: 'R',
    });
    expect(out).toBe('{{references}} $& $1 R');
  });

  it('lists unfilled content placeholders (which block submission) and record placeholders', () => {
    expect(markersIn(text)).toEqual([
      'organisation_name',
      'responsible_owner',
      'scope',
      'version',
      'unknown_x',
    ]);
    expect(unfilledContent(text)).toEqual(['organisation_name', 'responsible_owner', 'scope']);
    expect(recordPlaceholdersIn(text)).toEqual(['version']);
  });
});

describe('template import', () => {
  const issuesOf = (input: unknown): string[] => {
    try {
      parseTemplateImport(input);
    } catch (e) {
      if (e instanceof TemplateFormatError) return e.issues.map((i) => i.message);
      throw e;
    }
    return [];
  };

  it('accepts a body that uses only supported placeholders', () => {
    const doc = parseTemplateImport({
      ...base,
      body: '# TEST\n\n{{organisation_name}} {{review_date}}',
      control_codes: ['TEST-CTL-1', 'TEST-CTL-1'],
    });
    expect(doc.control_codes).toEqual(['TEST-CTL-1']);
  });

  it('reports unknown, malformed and unmatched placeholders together', () => {
    const issues = issuesOf({ ...base, body: '{{not_supported}} {{has space}} {{ unclosed' });
    expect(issues.some((m) => m.includes('unknown placeholder {{not_supported}}'))).toBe(true);
    expect(issues.some((m) => m.startsWith('malformed placeholder'))).toBe(true);
    expect(issues.some((m) => m.includes('unmatched placeholder brace'))).toBe(true);
  });

  it('refuses an empty body and unknown fields', () => {
    expect(issuesOf({ ...base, body: '' }).length).toBeGreaterThan(0);
    expect(issuesOf({ ...base, body: 'x', extra: 1 }).length).toBeGreaterThan(0);
  });

  it('hashes exactly the body text', () => {
    expect(sha256Hex('TEST')).toBe(
      '94ee059335e587e501cc4bf90613e0814f00a7b08bc7c648fd865a2af6a22cc2',
    );
  });
});

describe('markdown', () => {
  it('escapes HTML and refuses unsafe links', () => {
    const html = markdownToHtml(
      '<script>x</script> [a](javascript:alert(1)) [b](https://example.test/) **bold**',
    );
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('javascript:');
    // Links are shown as their text and address, never as live markup.
    expect(html).not.toContain('<a ');
    expect(html).toContain('https://example.test/');
    expect(html).toContain('<strong>bold</strong>');
  });

  it('parses headings, lists, tables and code blocks', () => {
    const blocks = parseMarkdown(
      [
        '# H1',
        '',
        '- one',
        '- two',
        '',
        '| A | B |',
        '| --- | --- |',
        '| 1 | 2 |',
        '',
        '```',
        '{{scope}} <b>',
        '```',
      ].join('\n'),
    );
    expect(blocks.map((b) => b.t)).toEqual(['heading', 'list', 'table', 'code']);
  });
});
