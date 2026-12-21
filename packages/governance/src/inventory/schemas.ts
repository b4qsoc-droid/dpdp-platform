/**
 * M17 data inventory: request shapes. snake_case on the wire (docs/openapi.yaml).
 * Plain text only: no personal data belongs in an inventory entry, it describes systems.
 */
import { z } from 'zod';

export const DATA_ASSET_TYPES = [
  'APPLICATION',
  'DATABASE',
  'FILE_STORE',
  'SAAS_SERVICE',
  'DEVICE',
  'PAPER_RECORDS',
  'OTHER',
] as const;

const uuid = z.uuid();
const text = (max: number) => z.string().trim().min(1).max(max);

const assetFields = {
  name: text(200),
  asset_type: z.enum(DATA_ASSET_TYPES),
  description: text(2000).nullish(),
  /** Where the data originates, e.g. "Website signup form". */
  source: text(200).nullish(),
  department_id: uuid.nullish(),
  owner_user_id: uuid.nullish(),
  /** M19 category (classification). */
  classification_id: uuid.nullish(),
  hosting_vendor_id: uuid.nullish(),
  storage_location: text(200).nullish(),
  /** ISO 3166-1 alpha-2, upper case. */
  hosting_country_code: z
    .string()
    .regex(/^[A-Z]{2}$/)
    .nullish(),
  safeguards: text(2000).nullish(),
  data_element_ids: z.array(uuid).max(200).optional(),
};

export const dataAssetCreateSchema = z.object(assetFields).strict();

export const dataAssetUpdateSchema = z
  .object(assetFields)
  .partial()
  .extend({ status: z.enum(['ACTIVE', 'RETIRED']).optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

export type DataAssetCreate = z.infer<typeof dataAssetCreateSchema>;
export type DataAssetUpdate = z.infer<typeof dataAssetUpdateSchema>;

/** The CSV import body: the text of the file. Limits are enforced again by the parser. */
export const dataAssetImportSchema = z.object({ csv: z.string().min(1).max(1_000_000) }).strict();
