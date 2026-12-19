/** Display labels for the governance screens (M17, M20, M29, M38). Labels only: no legal wording. */
import type { Schemas } from '@dpdp/shared-types';

export const ASSET_TYPE_LABEL: Record<Schemas['DataAssetType'], string> = {
  APPLICATION: 'Application',
  DATABASE: 'Database',
  FILE_STORE: 'File store',
  SAAS_SERVICE: 'SaaS service',
  DEVICE: 'Device',
  PAPER_RECORDS: 'Paper records',
  OTHER: 'Other',
};

export const ROPA_STATUS_LABEL: Record<Schemas['RopaStatus'], string> = {
  DRAFT: 'Draft',
  IN_REVIEW: 'In review',
  APPROVED: 'Approved',
  ARCHIVED: 'Archived',
};

export const LAWFUL_GROUND_LABEL: Record<Schemas['LawfulGround'], string> = {
  CONSENT: 'Consent',
  LEGITIMATE_USE: 'Legitimate use',
};

/** The clause letter only. Which clause applies is for the legal owner to confirm. */
export const clauseLabel = (clause: string) =>
  `Section 7 clause (${clause.slice(-1).toLowerCase()})`;

export const EVIDENCE_STATUS_LABEL: Record<Schemas['EvidenceStatus'], string> = {
  SUBMITTED: 'Submitted',
  IN_REVIEW: 'In review',
  ACCEPTED: 'Accepted',
  REJECTED: 'Rejected',
  EXPIRED: 'Expired',
  SUPERSEDED: 'Superseded',
};

export const EVIDENCE_TYPE_LABEL: Record<Schemas['EvidenceType'], string> = {
  FILE: 'File',
  URL: 'Link (URL)',
  SYSTEM_RECORD: 'System record',
  ATTESTATION: 'Attestation',
  SCREENSHOT: 'Screenshot (file)',
};

export const SCAN_LABEL: Record<string, string> = {
  PENDING: 'Pending scan',
  CLEAN: 'Scanned: clean',
  INFECTED: 'Scanned: infected',
  ERROR: 'Scan failed',
};

/** What a scan state means for the person looking at it. Nothing here is softened. */
export const SCAN_MEANING: Record<string, string> = {
  PENDING:
    'Not scanned yet. This file cannot be approved or downloaded until the malware scanner has checked it. If no scanner is running in this environment, it stays pending.',
  CLEAN: 'The file passed the malware scan.',
  INFECTED: 'The scan found malware. The file was deleted and cannot be approved.',
  ERROR:
    'The scan did not complete. The file stays in quarantine and cannot be approved or downloaded.',
};

/** Row-level codes of a refused CSV import (docs/M17-DATA-INVENTORY.md). */
export const IMPORT_CODE_LABEL: Record<string, string> = {
  required: 'A value is required',
  invalid_value: 'The value is not allowed',
  too_long: 'The value is too long',
  too_many: 'Too many values in this cell',
  duplicate_name: 'The name appears more than once in the file',
  name_exists: 'An asset with this name already exists',
  unknown_department: 'No department with this name',
  unknown_owner: 'No active member with this email address',
  unknown_category: 'No category with this name',
  unknown_vendor: 'No vendor with this name',
  unknown_data_element: 'No data element with this name',
  missing_column: 'A required column is missing',
  unknown_column: 'This column is not recognised',
  duplicate_column: 'This column appears twice',
  too_many_columns: 'The file has too many columns',
  too_many_rows: 'The file has too many rows (maximum 1000)',
  too_many_cells: 'The file has too many cells',
  file_too_large: 'The file is too large (maximum 1 MB)',
  empty_file: 'The file is empty',
  no_rows: 'The file has a header but no rows',
  malformed_csv: 'The file is not valid CSV (check the quotes)',
};
