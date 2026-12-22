import { sha256Hex } from '@dpdp/crypto';
import { z } from 'zod';
import { canonicalJson } from './util.js';

/** Raw HTML is refused everywhere: no `<` or `>` in any string. Clients render text, never markup. */
const hasControlChars = (s: string) =>
  [...s].some((c) => {
    const n = c.charCodeAt(0);
    return n < 32 && n !== 9 && n !== 10 && n !== 13;
  });

const text = (min: number, max: number) =>
  z
    .string()
    .min(min)
    .max(max)
    .refine((s) => !/[<>]/.test(s), 'markup is not allowed')
    .refine((s) => !hasControlChars(s), 'control characters are not allowed');

/** https absolute URL, or a relative path with a single leading slash. Nothing else. */
const href = z
  .string()
  .min(1)
  .max(2000)
  .refine((v) => {
    if (hasControlChars(v) || /[\\\s<>]/.test(v)) return false;
    if (v.startsWith('/')) return !v.startsWith('//');
    return URL.canParse(v) && new URL(v).protocol === 'https:';
  }, 'link must be https or a relative path');

export const LINK_KINDS = ['WITHDRAWAL', 'RIGHTS', 'GRIEVANCE', 'BOARD', 'OTHER'] as const;

export const noticeLinkSchema = z
  .object({ label: text(1, 120), href, kind: z.enum(LINK_KINDS) })
  .strict();

/**
 * Structured notice content. There is deliberately no "checked" / "default" field: consent can
 * never be pre-selected by a notice.
 */
export const noticeContentSchema = z
  .object({
    sections: z
      .array(
        z
          .object({
            heading: text(1, 200),
            paragraphs: z.array(text(1, 4000)).min(1).max(20),
            links: z.array(noticeLinkSchema).max(10).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(30),
  })
  .strict();
export type NoticeContent = z.infer<typeof noticeContentSchema>;

/** Locale tag such as en-IN, hi, ta-IN. Lower-case language, optional subtags. */
export const localeSchema = z
  .string()
  .max(35)
  .regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/);

/** Approval gate: a withdrawal link and a rights or grievance link must be present. */
export function missingRequiredLinks(content: NoticeContent): string[] {
  const kinds = new Set(content.sections.flatMap((s) => (s.links ?? []).map((l) => l.kind)));
  const missing: string[] = [];
  if (!kinds.has('WITHDRAWAL')) missing.push('withdrawal link');
  if (!kinds.has('RIGHTS') && !kinds.has('GRIEVANCE')) missing.push('rights or grievance link');
  return missing;
}

export interface HashedNoticeVersion {
  locale: string;
  title: string;
  content: unknown;
  purposes: { purposeVersionId: string; isOptional: boolean; displayOrder: number }[];
}

/**
 * SHA-256 over the canonical JSON of { locale, title, content, purposes }. The purpose links are
 * included because they are part of what the Data Principal was shown.
 */
export function noticeContentHash(v: HashedNoticeVersion): string {
  const purposes = [...v.purposes]
    .sort(
      (a, b) =>
        a.displayOrder - b.displayOrder || a.purposeVersionId.localeCompare(b.purposeVersionId),
    )
    .map((p) => ({
      purpose_version_id: p.purposeVersionId,
      is_optional: p.isOptional,
      display_order: p.displayOrder,
    }));
  return sha256Hex(
    canonicalJson({ locale: v.locale, title: v.title, content: v.content, purposes }),
  );
}
