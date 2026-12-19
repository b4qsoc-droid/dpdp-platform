import type { Schemas } from '@dpdp/shared-types';

/** Catalogue keys for the document (M28) enums. Presentation only. */
export const DOC_STATUS_LABEL_KEY: Record<Schemas['DocumentStatus'], string> = {
  DRAFT: 'labels.documentStatus.DRAFT',
  IN_REVIEW: 'labels.documentStatus.IN_REVIEW',
  APPROVED: 'labels.documentStatus.APPROVED',
  PUBLISHED: 'labels.documentStatus.PUBLISHED',
  ARCHIVED: 'labels.documentStatus.ARCHIVED',
};

export const VERSION_STATE_LABEL_KEY: Record<Schemas['DocumentVersionState'], string> = {
  DRAFT: 'labels.versionState.DRAFT',
  IN_REVIEW: 'labels.versionState.IN_REVIEW',
  APPROVED: 'labels.versionState.APPROVED',
  PUBLISHED: 'labels.versionState.PUBLISHED',
  SUPERSEDED: 'labels.versionState.SUPERSEDED',
};

export const TEMPLATE_STATUS_LABEL_KEY: Record<Schemas['TemplateStatus'], string> = {
  DRAFT: 'labels.templateStatus.DRAFT',
  APPROVED: 'labels.templateStatus.APPROVED',
  RETIRED: 'labels.templateStatus.RETIRED',
};

export const SCAN_LABEL_KEY: Record<Schemas['DocumentFile']['scan_status'], string> = {
  PENDING: 'labels.scan.PENDING',
  CLEAN: 'labels.scan.CLEAN',
  INFECTED: 'labels.scan.INFECTED',
  ERROR: 'labels.scan.ERROR',
};

export const SOURCE_LABEL_KEY: Record<Schemas['DocumentSummary']['source'], string> = {
  TEMPLATE: 'labels.documentSource.TEMPLATE',
  UPLOAD: 'labels.documentSource.UPLOAD',
};

export const EXPORT_FORMAT_LABEL_KEY: Record<Schemas['DocumentExport']['format'], string> = {
  PDF: 'labels.exportFormat.PDF',
  MARKDOWN: 'labels.exportFormat.MARKDOWN',
};

export const DOC_STATUS_VARIANT: Record<
  Schemas['DocumentStatus'],
  'success' | 'warning' | 'secondary' | 'outline'
> = {
  DRAFT: 'secondary',
  IN_REVIEW: 'warning',
  APPROVED: 'success',
  PUBLISHED: 'success',
  ARCHIVED: 'outline',
};

/** The file types an upload accepts (UploadSpec.content_type), by extension. */
export const UPLOAD_TYPES: Record<string, Schemas['UploadSpec']['content_type']> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  md: 'text/markdown',
  txt: 'text/plain',
};
export const UPLOAD_ACCEPT = '.pdf,.docx,.md,.txt';
export const UPLOAD_MAX_BYTES = 20 * 1024 * 1024;

/** A day (yyyy-mm-dd, UTC) as the ISO instant the API takes, or null. */
export function dayToIso(day: string): string | null {
  return day ? new Date(`${day}T00:00:00.000Z`).toISOString() : null;
}
/** An ISO instant as the yyyy-mm-dd a date input shows. */
export function isoToDay(iso: string | null | undefined): string {
  return iso ? iso.slice(0, 10) : '';
}
