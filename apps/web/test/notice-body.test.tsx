import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { NoticeBody } from '../src/components/notice-body';

const render = (content: unknown) => renderToStaticMarkup(<NoticeBody content={content} />);

describe('NoticeBody', () => {
  it('renders markup in the content as text, never as elements', () => {
    const html = render({
      sections: [
        {
          heading: '<script>alert(1)</script>',
          paragraphs: ['<img src=x onerror=alert(2)> and <b>bold</b>'],
        },
      ],
    });
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<b>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(2)&gt;');
  });

  it('links only https URLs and single-slash paths; everything else is plain text', () => {
    const link = (href: string) => ({ label: `L:${href}`, href, kind: 'OTHER' });
    const html = render({
      sections: [
        {
          heading: 'H',
          paragraphs: ['p'],
          links: [
            link('https://example.test/rights'),
            link('/p/centre/me'),
            link('javascript:alert(1)'),
            link('//evil.example.test'),
            link('http://example.test'),
            link('data:text/html,x'),
          ],
        },
      ],
    });
    expect(html).toContain('href="https://example.test/rights"');
    expect(html).toContain('href="/p/centre/me"');
    expect(html).not.toMatch(/href="(javascript|data|http:|\/\/)/);
    expect(html).toContain('L:javascript:alert(1)'); // shown as text
  });

  it('renders nothing for a shape it does not know', () => {
    expect(render(null)).toBe('');
    expect(render('<script>x</script>')).toBe('');
    expect(render({ sections: 'x' })).toBe('');
  });

  it('tolerates a section without paragraphs or links', () => {
    expect(render({ sections: [{ heading: 'Only a heading' }] })).toContain('Only a heading');
  });
});
