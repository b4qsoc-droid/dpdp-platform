import type { Schemas } from '@dpdp/shared-types';

type Content = Schemas['CatalogueVersionContent'];
type EvidenceType = Content['controls'][number]['evidence_criteria'][number]['evidence_type'];

/** Message keys (messages/en.json) for the catalogue console's enums. Presentation only. */
export const CATALOGUE_STATUS_LABEL_KEY: Record<Schemas['CatalogueStatus'], string> = {
  DRAFT: 'labels.catalogueStatus.DRAFT',
  APPROVED: 'labels.catalogueStatus.APPROVED',
  RETIRED: 'labels.catalogueStatus.RETIRED',
};

export const CATALOGUE_STATUS_VARIANT: Record<
  Schemas['CatalogueStatus'],
  'secondary' | 'success' | 'outline'
> = {
  DRAFT: 'secondary',
  APPROVED: 'success',
  RETIRED: 'outline',
};

export const ANSWER_TYPE_LABEL_KEY: Record<Schemas['AnswerType'], string> = {
  BOOLEAN: 'labels.answerType.BOOLEAN',
  SINGLE_CHOICE: 'labels.answerType.SINGLE_CHOICE',
  MULTI_CHOICE: 'labels.answerType.MULTI_CHOICE',
  TEXT: 'labels.answerType.TEXT',
  NUMBER: 'labels.answerType.NUMBER',
};

export const EVIDENCE_TYPE_LABEL_KEY: Record<EvidenceType, string> = {
  FILE: 'labels.evidenceType.FILE',
  URL: 'labels.evidenceType.URL',
  SYSTEM_RECORD: 'labels.evidenceType.SYSTEM_RECORD',
  ATTESTATION: 'labels.evidenceType.ATTESTATION',
  SCREENSHOT: 'labels.evidenceType.SCREENSHOT',
};

/**
 * The message key for an evidence type, or null for a code the catalogue format does not define (the
 * control detail carries it as a plain string): callers then show the code as it is.
 */
export function evidenceTypeLabelKey(type: string): string | null {
  return Object.hasOwn(EVIDENCE_TYPE_LABEL_KEY, type)
    ? EVIDENCE_TYPE_LABEL_KEY[type as EvidenceType]
    : null;
}
