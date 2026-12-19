/**
 * Template placeholders (M28). A template is Markdown supplied by the GRC owner; `{{name}}` marks a value
 * the platform fills. Only the names below exist: an import that uses any other name is refused, so a typo
 * can never survive into a client's document unnoticed.
 *
 * Two kinds:
 *   - CONTENT placeholders are filled once, when a draft is generated, from the workspace profile and the
 *     generation form. After that they are ordinary text the editor owns. One left unfilled stays in the
 *     draft as `{{name}}` and blocks submission until someone writes the text.
 *   - RECORD placeholders stay in the draft and are filled from the document's own fields whenever it is
 *     shown or exported, and frozen into the text at approval: the version number, the approval date and
 *     the effective and review dates. A new version therefore starts with them unfilled again.
 */
import { createHash } from 'node:crypto';

export const CONTENT_PLACEHOLDERS = [
  'organisation_name',
  'responsible_owner',
  'scope',
  'references',
] as const;
export const RECORD_PLACEHOLDERS = [
  'version',
  'approval_date',
  'effective_date',
  'review_date',
] as const;
export const PLACEHOLDERS = [...CONTENT_PLACEHOLDERS, ...RECORD_PLACEHOLDERS] as const;

export type ContentPlaceholder = (typeof CONTENT_PLACEHOLDERS)[number];
export type RecordPlaceholder = (typeof RECORD_PLACEHOLDERS)[number];
export type Placeholder = (typeof PLACEHOLDERS)[number];

/** `{{ name }}` with optional spaces. The name is what the template wrote, validated separately. */
const MARKER = /\{\{\s*([A-Za-z0-9_.-]*)\s*\}\}/g;

export const isPlaceholder = (name: string): name is Placeholder =>
  (PLACEHOLDERS as readonly string[]).includes(name);

/** Every marker name in the text, in order of first appearance (unknown names included). */
export function markersIn(text: string): string[] {
  return [...new Set([...text.matchAll(MARKER)].map((m) => m[1]!))];
}

/** Replaces the given placeholders; any other marker is left exactly as written. */
export function fillPlaceholders(
  text: string,
  values: Partial<Record<Placeholder, string>>,
): string {
  return text.replace(MARKER, (all, name: string) => {
    const v = isPlaceholder(name) ? values[name] : undefined;
    return v === undefined ? all : v;
  });
}

/** Content placeholders still unfilled in a draft (they block submission). */
export const unfilledContent = (text: string): ContentPlaceholder[] =>
  markersIn(text).filter((n): n is ContentPlaceholder =>
    (CONTENT_PLACEHOLDERS as readonly string[]).includes(n),
  );

/** Record placeholders a draft uses (their fields must be set before submission where they need one). */
export const recordPlaceholdersIn = (text: string): RecordPlaceholder[] =>
  markersIn(text).filter((n): n is RecordPlaceholder =>
    (RECORD_PLACEHOLDERS as readonly string[]).includes(n),
  );

export const sha256Hex = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex');

/** Dates in documents are calendar days (UTC), written the same way everywhere: 2027-01-31. */
export const isoDay = (d: Date): string => d.toISOString().slice(0, 10);
