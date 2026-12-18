/**
 * M21 data mapping: request shapes. A flow records where data goes: from a system in the
 * inventory (M17) to another system or to a recipient. It is a table, not a graph. No automatic
 * discovery (M18 is P2 and off): a person records each flow.
 */
import { z } from 'zod';

const uuid = z.uuid();
const text = (max: number) => z.string().trim().min(1).max(max);
const country = z.string().regex(/^[A-Z]{2}$/);

const fields = {
  source_asset_id: uuid,
  destination_asset_id: uuid.nullish(),
  recipient_id: uuid.nullish(),
  processing_activity_id: uuid.nullish(),
  /** What kind of data moves, in words (for example "order history"). No personal data. */
  data_description: text(500),
  transfer_method: text(200).nullish(),
  frequency: text(100).nullish(),
  is_cross_border: z.boolean(),
  /** Required when the flow is cross-border, not allowed otherwise. */
  destination_country_code: country.nullish(),
};

export const dataFlowCreateSchema = z
  .object({ ...fields, is_cross_border: fields.is_cross_border.default(false) })
  .strict();
export const dataFlowUpdateSchema = z
  .object(fields)
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

export type DataFlowCreate = z.infer<typeof dataFlowCreateSchema>;
export type DataFlowUpdate = z.infer<typeof dataFlowUpdateSchema>;

export interface FlowRuleState {
  source_asset_id: string;
  destination_asset_id?: string | null;
  recipient_id?: string | null;
  is_cross_border: boolean;
  destination_country_code?: string | null;
}

export interface FlowViolation {
  field: string;
  code: string;
}

/** Exactly one destination, a different one from the source, and a consistent cross-border flag. */
export function flowViolations(s: FlowRuleState): FlowViolation[] {
  const v: FlowViolation[] = [];
  const hasAsset = !!s.destination_asset_id;
  const hasRecipient = !!s.recipient_id;
  if (hasAsset === hasRecipient) {
    v.push({ field: 'destination_asset_id', code: 'exactly_one_destination' });
  }
  if (hasAsset && s.destination_asset_id === s.source_asset_id) {
    v.push({ field: 'destination_asset_id', code: 'same_as_source' });
  }
  if (s.is_cross_border && !s.destination_country_code) {
    v.push({ field: 'destination_country_code', code: 'required_for_cross_border' });
  }
  if (!s.is_cross_border && s.destination_country_code) {
    v.push({ field: 'destination_country_code', code: 'not_allowed_without_cross_border' });
  }
  return v;
}
