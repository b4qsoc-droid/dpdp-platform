/**
 * M19 classification categories (configurable per workspace), e.g. "Financial", "Health".
 * A person decides what a category means and which data it covers. The platform never classifies
 * data automatically (data discovery, M18, is P2 and off).
 */
import { z } from 'zod';

export const SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;

const fields = {
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().min(1).max(1000).nullish(),
  risk_level: z.enum(SEVERITIES),
};

export const classificationCreateSchema = z.object(fields).strict();
export const classificationUpdateSchema = z
  .object(fields)
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

export type ClassificationCreate = z.infer<typeof classificationCreateSchema>;
export type ClassificationUpdate = z.infer<typeof classificationUpdateSchema>;
