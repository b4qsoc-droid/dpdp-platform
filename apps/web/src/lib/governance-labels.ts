/** Message keys for the governance screens' labels (messages/en.json `governance.*`). Labels only: no legal wording. */
import type { Schemas } from '@dpdp/shared-types';

export const ASSET_TYPE_LABEL_KEY: Record<Schemas['DataAssetType'], string> = {
  APPLICATION: 'governance.assetType.APPLICATION',
  DATABASE: 'governance.assetType.DATABASE',
  FILE_STORE: 'governance.assetType.FILE_STORE',
  SAAS_SERVICE: 'governance.assetType.SAAS_SERVICE',
  DEVICE: 'governance.assetType.DEVICE',
  PAPER_RECORDS: 'governance.assetType.PAPER_RECORDS',
  OTHER: 'governance.assetType.OTHER',
};

export const ROPA_STATUS_LABEL_KEY: Record<Schemas['RopaStatus'], string> = {
  DRAFT: 'governance.ropaStatus.DRAFT',
  IN_REVIEW: 'governance.ropaStatus.IN_REVIEW',
  APPROVED: 'governance.ropaStatus.APPROVED',
  ARCHIVED: 'governance.ropaStatus.ARCHIVED',
};

export const LAWFUL_GROUND_LABEL_KEY: Record<Schemas['LawfulGround'], string> = {
  CONSENT: 'governance.lawfulGround.CONSENT',
  LEGITIMATE_USE: 'governance.lawfulGround.LEGITIMATE_USE',
};

export const EVIDENCE_STATUS_LABEL_KEY: Record<Schemas['EvidenceStatus'], string> = {
  SUBMITTED: 'governance.evidenceStatus.SUBMITTED',
  IN_REVIEW: 'governance.evidenceStatus.IN_REVIEW',
  ACCEPTED: 'governance.evidenceStatus.ACCEPTED',
  REJECTED: 'governance.evidenceStatus.REJECTED',
  EXPIRED: 'governance.evidenceStatus.EXPIRED',
  SUPERSEDED: 'governance.evidenceStatus.SUPERSEDED',
};

export const EVIDENCE_TYPE_LABEL_KEY: Record<Schemas['EvidenceType'], string> = {
  FILE: 'governance.evidenceType.FILE',
  URL: 'governance.evidenceType.URL',
  SYSTEM_RECORD: 'governance.evidenceType.SYSTEM_RECORD',
  ATTESTATION: 'governance.evidenceType.ATTESTATION',
  SCREENSHOT: 'governance.evidenceType.SCREENSHOT',
};

export const RECIPIENT_TYPE_LABEL_KEY: Record<string, string> = {
  DATA_PROCESSOR: 'governance.recipientType.DATA_PROCESSOR',
  DATA_FIDUCIARY: 'governance.recipientType.DATA_FIDUCIARY',
  GOVERNMENT_AUTHORITY: 'governance.recipientType.GOVERNMENT_AUTHORITY',
  INTERNAL_TEAM: 'governance.recipientType.INTERNAL_TEAM',
  OTHER: 'governance.recipientType.OTHER',
};

export const SCAN_LABEL_KEY: Record<string, string> = {
  PENDING: 'governance.scan.PENDING',
  CLEAN: 'governance.scan.CLEAN',
  INFECTED: 'governance.scan.INFECTED',
  ERROR: 'governance.scan.ERROR',
};

export const SCAN_MEANING_LABEL_KEY: Record<string, string> = {
  PENDING: 'governance.scanMeaning.PENDING',
  CLEAN: 'governance.scanMeaning.CLEAN',
  INFECTED: 'governance.scanMeaning.INFECTED',
  ERROR: 'governance.scanMeaning.ERROR',
};

export const IMPORT_CODE_LABEL_KEY: Record<string, string> = {
  required: 'governance.importCode.required',
  invalid_value: 'governance.importCode.invalid_value',
  too_long: 'governance.importCode.too_long',
  too_many: 'governance.importCode.too_many',
  duplicate_name: 'governance.importCode.duplicate_name',
  name_exists: 'governance.importCode.name_exists',
  unknown_department: 'governance.importCode.unknown_department',
  unknown_owner: 'governance.importCode.unknown_owner',
  unknown_category: 'governance.importCode.unknown_category',
  unknown_vendor: 'governance.importCode.unknown_vendor',
  unknown_data_element: 'governance.importCode.unknown_data_element',
  missing_column: 'governance.importCode.missing_column',
  unknown_column: 'governance.importCode.unknown_column',
  duplicate_column: 'governance.importCode.duplicate_column',
  too_many_columns: 'governance.importCode.too_many_columns',
  too_many_rows: 'governance.importCode.too_many_rows',
  too_many_cells: 'governance.importCode.too_many_cells',
  file_too_large: 'governance.importCode.file_too_large',
  empty_file: 'governance.importCode.empty_file',
  no_rows: 'governance.importCode.no_rows',
  malformed_csv: 'governance.importCode.malformed_csv',
};

/** The label for a value; a value the table does not know is shown as its code. */
export const labelOf = (
  t: (key: string) => string,
  table: Record<string, string>,
  value: string,
): string => (table[value] ? t(table[value]) : value);

/** The clause letter only. Which clause applies is for the legal owner to confirm. */
export const clauseLetter = (clause: string) => clause.slice(-1).toLowerCase();
