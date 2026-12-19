/**
 * A deliberately small Markdown reader for policy documents (M28). It produces a plain data tree
 * (blocks of inline runs) that two renderers share: `markdownToHtml` (the PDF export, every text run
 * escaped) and the web preview (React elements built from the same tree, so no HTML string ever reaches
 * the browser). Raw HTML in the source is text, never markup.
 *
 * Supported: ATX headings (#..######), paragraphs, bullet and numbered lists (one level; indentation is
 * not nested), block quotes, fenced code, horizontal rules, GitHub-style pipe tables, and inline
 * **strong**, *emphasis* / _emphasis_, `code` and [label](https://link). A link is kept as text plus its
 * address (only http, https and mailto addresses are kept); nothing is fetched or made clickable in a PDF.
 */
import { esc } from '../reports/html.js';

export type Inline =
  | { t: 'text'; v: string }
  | { t: 'strong'; c: Inline[] }
  | { t: 'em'; c: Inline[] }
  | { t: 'code'; v: string }
  | { t: 'link'; c: Inline[]; href: string | null };

export type Block =
  | { t: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; c: Inline[] }
  | { t: 'paragraph'; c: Inline[] }
  | { t: 'list'; ordered: boolean; start: number; items: Inline[][] }
  | { t: 'quote'; c: Inline[] }
  | { t: 'code'; v: string }
  | { t: 'rule' }
  | { t: 'table'; head: Inline[][]; rows: Inline[][][] };

/** Longest source the reader accepts (characters). */
export const MAX_MARKDOWN_LENGTH = 200_000;

// ---- Inline ---------------------------------------------------------------------------------------

const SAFE_HREF = /^(https?:\/\/[^\s]+|mailto:[^\s]+)$/i;

export function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  let text = '';
  const flush = () => {
    if (text) out.push({ t: 'text', v: text });
    text = '';
  };
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === '\\' && i + 1 < src.length && /[\\`*_[\]()#+\-.!|{}]/.test(src[i + 1]!)) {
      text += src[i + 1];
      i += 2;
      continue;
    }
    if (ch === '`') {
      const end = src.indexOf('`', i + 1);
      if (end > i) {
        flush();
        out.push({ t: 'code', v: src.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    if ((ch === '*' || ch === '_') && src[i + 1] === ch) {
      const end = src.indexOf(ch + ch, i + 2);
      if (end > i + 2) {
        flush();
        out.push({ t: 'strong', c: parseInline(src.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    if ((ch === '*' || ch === '_') && src[i + 1] !== ch && src[i + 1] !== ' ') {
      const end = src.indexOf(ch, i + 1);
      if (end > i + 1 && src[end - 1] !== ' ') {
        flush();
        out.push({ t: 'em', c: parseInline(src.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }
    if (ch === '[') {
      const close = src.indexOf('](', i + 1);
      const end = close > i ? src.indexOf(')', close + 2) : -1;
      if (close > i && end > close) {
        const href = src.slice(close + 2, end).trim();
        flush();
        out.push({
          t: 'link',
          c: parseInline(src.slice(i + 1, close)),
          href: SAFE_HREF.test(href) ? href : null,
        });
        i = end + 1;
        continue;
      }
    }
    text += ch;
    i += 1;
  }
  flush();
  return out;
}

// ---- Blocks ---------------------------------------------------------------------------------------

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBERED = /^\s*(\d{1,9})[.)]\s+(.*)$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const FENCE = /^\s*(```|~~~)/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

const cells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, '|'));

export function parseMarkdown(source: string): Block[] {
  const lines = source.slice(0, MAX_MARKDOWN_LENGTH).replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;
  const isBlank = (l: string | undefined) => l === undefined || l.trim() === '';
  const startsBlock = (l: string) =>
    HEADING.test(l) ||
    BULLET.test(l) ||
    NUMBERED.test(l) ||
    RULE.test(l) ||
    FENCE.test(l) ||
    l.trimStart().startsWith('>');

  while (i < lines.length) {
    const line = lines[i]!;
    if (isBlank(line)) {
      i += 1;
      continue;
    }
    if (FENCE.test(line)) {
      const marker = FENCE.exec(line)![1]!;
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i]!.trimStart().startsWith(marker)) body.push(lines[i++]!);
      i += 1; // closing fence (or end of input)
      blocks.push({ t: 'code', v: body.join('\n') });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({
        t: 'heading',
        level: heading[1]!.length as 1 | 2 | 3 | 4 | 5 | 6,
        c: parseInline(heading[2]!),
      });
      i += 1;
      continue;
    }
    if (RULE.test(line)) {
      blocks.push({ t: 'rule' });
      i += 1;
      continue;
    }
    if (line.includes('|') && TABLE_SEPARATOR.test(lines[i + 1] ?? '')) {
      const head = cells(line).map(parseInline);
      i += 2;
      const rows: Inline[][][] = [];
      while (i < lines.length && !isBlank(lines[i]) && lines[i]!.includes('|')) {
        rows.push(cells(lines[i]!).map(parseInline));
        i += 1;
      }
      blocks.push({ t: 'table', head, rows });
      continue;
    }
    if (line.trimStart().startsWith('>')) {
      const body: string[] = [];
      while (i < lines.length && lines[i]!.trimStart().startsWith('>')) {
        body.push(lines[i]!.trimStart().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ t: 'quote', c: parseInline(body.join(' ')) });
      continue;
    }
    const bullet = BULLET.exec(line);
    const numbered = NUMBERED.exec(line);
    if (bullet || numbered) {
      const ordered = !bullet;
      const pattern = ordered ? NUMBERED : BULLET;
      const items: string[] = [];
      const start = numbered ? Number(numbered[1]) : 1;
      while (i < lines.length) {
        const m = pattern.exec(lines[i]!);
        if (m) {
          items.push(ordered ? m[2]! : m[1]!);
        } else if (!isBlank(lines[i]) && /^\s{2,}/.test(lines[i]!) && items.length) {
          items[items.length - 1] += ` ${lines[i]!.trim()}`; // continuation line
        } else break;
        i += 1;
      }
      blocks.push({ t: 'list', ordered, start, items: items.map(parseInline) });
      continue;
    }
    const para: string[] = [];
    while (
      i < lines.length &&
      !isBlank(lines[i]) &&
      (para.length === 0 || !startsBlock(lines[i]!))
    ) {
      para.push(lines[i]!.trim());
      i += 1;
    }
    blocks.push({ t: 'paragraph', c: parseInline(para.join(' ')) });
  }
  return blocks;
}

// ---- HTML (PDF export) ----------------------------------------------------------------------------

export function inlineToHtml(runs: Inline[]): string {
  return runs
    .map((r) => {
      switch (r.t) {
        case 'text':
          return esc(r.v);
        case 'strong':
          return `<strong>${inlineToHtml(r.c)}</strong>`;
        case 'em':
          return `<em>${inlineToHtml(r.c)}</em>`;
        case 'code':
          return `<code>${esc(r.v)}</code>`;
        case 'link':
          return r.href
            ? `${inlineToHtml(r.c)} <span class="muted">(${esc(r.href)})</span>`
            : inlineToHtml(r.c);
      }
    })
    .join('');
}

export function blocksToHtml(blocks: Block[]): string {
  return blocks
    .map((b) => {
      switch (b.t) {
        case 'heading':
          return `<h${b.level}>${inlineToHtml(b.c)}</h${b.level}>`;
        case 'paragraph':
          return `<p>${inlineToHtml(b.c)}</p>`;
        case 'list': {
          const tag = b.ordered ? 'ol' : 'ul';
          const start = b.ordered && b.start !== 1 ? ` start="${b.start}"` : '';
          return `<${tag}${start}>${b.items.map((it) => `<li>${inlineToHtml(it)}</li>`).join('')}</${tag}>`;
        }
        case 'quote':
          return `<blockquote>${inlineToHtml(b.c)}</blockquote>`;
        case 'code':
          return `<pre><code>${esc(b.v)}</code></pre>`;
        case 'rule':
          return '<hr>';
        case 'table':
          return `<table class="grid"><thead><tr>${b.head.map((h) => `<th>${inlineToHtml(h)}</th>`).join('')}</tr></thead><tbody>${b.rows
            .map((r) => `<tr>${r.map((c) => `<td>${inlineToHtml(c)}</td>`).join('')}</tr>`)
            .join('')}</tbody></table>`;
      }
    })
    .join('\n');
}

export const markdownToHtml = (source: string): string => blocksToHtml(parseMarkdown(source));
