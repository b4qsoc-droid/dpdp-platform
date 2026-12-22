import { z } from 'zod';

/** Slugs that would collide with application routes or look official. */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'admin',
  'api',
  'app',
  'assets',
  'auth',
  'dpdp',
  'help',
  'login',
  'logout',
  'p',
  'platform',
  'privacy',
  'public',
  'sdk',
  'signup',
  'static',
  'status',
  'support',
  'www',
]);

export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/** Allow-list only: a file id and two hex colours. Unknown keys (html, css, style, url) are refused. */
export const brandingSchema = z
  .object({
    logo_file_id: z.uuid().optional(),
    primary_color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    accent_color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
  })
  .strict();
export type Branding = z.infer<typeof brandingSchema>;

export const updateCentreBody = z
  .object({
    slug: z
      .string()
      .min(3)
      .max(40)
      .regex(SLUG_PATTERN)
      .refine((s) => !RESERVED_SLUGS.has(s), 'reserved'),
    display_name: z
      .string()
      .trim()
      .min(2)
      .max(120)
      .regex(/^[^<>]*$/, 'no markup'),
    branding: brandingSchema.default({}),
  })
  .strict();
