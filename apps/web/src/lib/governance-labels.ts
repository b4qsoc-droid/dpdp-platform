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

// ---- Breach (M26) --------------------------------------------------------------------------------

export const INCIDENT_STATUS_LABEL: Record<string, string> = {
  REPORTED: 'Reported',
  TRIAGE: 'In triage',
  CONFIRMED_BREACH: 'Confirmed breach',
  NOT_A_BREACH: 'Not a breach',
  CONTAINED: 'Contained',
  NOTIFYING: 'Notifying',
  CLOSED: 'Closed',
};

/** The moves the state machine allows from each status (the API checks them again). */
export const INCIDENT_NEXT: Record<string, { to: string; label: string; needsReason?: boolean }[]> =
  {
    REPORTED: [{ to: 'TRIAGE', label: 'Start triage' }],
    TRIAGE: [
      { to: 'CONFIRMED_BREACH', label: 'Confirm as a breach' },
      { to: 'NOT_A_BREACH', label: 'Rule out a breach', needsReason: true },
    ],
    CONFIRMED_BREACH: [{ to: 'CONTAINED', label: 'Mark contained' }],
    CONTAINED: [{ to: 'NOTIFYING', label: 'Start notifying' }],
    NOTIFYING: [{ to: 'CLOSED', label: 'Close the incident' }],
    NOT_A_BREACH: [{ to: 'CLOSED', label: 'Close the incident' }],
    CLOSED: [],
  };

export const AUDIENCE_LABEL: Record<string, string> = {
  DATA_PRINCIPALS: 'Data principals',
  DATA_PROTECTION_BOARD: 'Data Protection Board',
  CERT_IN: 'CERT-In',
  OTHER_AUTHORITY: 'Other authority',
  DATA_FIDUCIARY_CLIENT: 'Data fiduciary client',
};

export const NOTIFICATION_KIND_LABEL: Record<string, string> = {
  INTIMATION: 'Intimation',
  DETAILED_REPORT: 'Detailed report',
  UPDATE: 'Update',
};

export const NOTIFICATION_STATUS_LABEL: Record<string, string> = {
  DRAFT: 'Draft',
  APPROVED: 'Approved',
  SENT: 'Sent',
  FAILED: 'Failed',
};

export const SEVERITY_LABEL: Record<string, string> = {
  LOW: 'Low',
  MEDIUM: 'Medium',
  HIGH: 'High',
  CRITICAL: 'Critical',
};

// ---- Retention and legal holds (M22) -------------------------------------------------------------

export const RETENTION_TRIGGER_LABEL: Record<string, string> = {
  FROM_COLLECTION: 'From collection',
  PURPOSE_COMPLETION: 'When the purpose is completed',
  LAST_INTERACTION: 'From the last interaction',
  CONTRACT_END: 'From the end of the contract',
  CONSENT_WITHDRAWAL: 'On consent withdrawal',
  STATUTORY_PERIOD: 'Statutory period',
  MANUAL_REVIEW: 'Manual review',
};

// ---- Erasure (M23) -------------------------------------------------------------------------------

export const ERASURE_SOURCE_LABEL: Record<string, string> = {
  RETENTION_REVIEW: 'Retention review',
  PRIVACY_REQUEST: 'Privacy request',
  CONSENT_WITHDRAWAL: 'Consent withdrawal',
  MANUAL: 'Manual',
};

// ---- Vendors (M24) -------------------------------------------------------------------------------

export const VENDOR_ROLE_LABEL: Record<string, string> = {
  DATA_PROCESSOR: 'Processes data for us',
  DATA_FIDUCIARY: 'Decides how data is used (own fiduciary)',
  NO_PERSONAL_DATA: 'No personal data',
};

export const VENDOR_STATUS_LABEL: Record<string, string> = {
  PROPOSED: 'Proposed',
  ACTIVE: 'Active',
  UNDER_REVIEW: 'Under review',
  OFFBOARDED: 'Offboarded',
};

export const VENDOR_NEXT: Record<string, { to: string; label: string }[]> = {
  PROPOSED: [
    { to: 'ACTIVE', label: 'Activate' },
    { to: 'OFFBOARDED', label: 'Offboard' },
  ],
  ACTIVE: [
    { to: 'UNDER_REVIEW', label: 'Start review' },
    { to: 'OFFBOARDED', label: 'Offboard' },
  ],
  UNDER_REVIEW: [
    { to: 'ACTIVE', label: 'Back to active' },
    { to: 'OFFBOARDED', label: 'Offboard' },
  ],
  OFFBOARDED: [],
};

export const DUE_DILIGENCE_LABEL: Record<string, string> = {
  NOT_STARTED: 'Not started',
  IN_PROGRESS: 'In progress',
  SATISFACTORY: 'Satisfactory',
  CONCERNS: 'Concerns',
  UNSATISFACTORY: 'Unsatisfactory',
};

// ---- Audits and findings (M30) -------------------------------------------------------------------

export const AUDIT_STATUS_LABEL: Record<string, string> = {
  PLANNED: 'Planned',
  FIELDWORK: 'Fieldwork',
  REPORTING: 'Reporting',
  CLOSED: 'Closed',
};

export const FINDING_STATUS_LABEL: Record<string, string> = {
  OPEN: 'Open',
  REMEDIATION: 'In remediation',
  RETEST: 'Awaiting retest',
  CLOSED: 'Closed',
  RISK_ACCEPTED: 'Risk accepted',
};

export const FINDING_NEXT: Record<string, { to: string; label: string }[]> = {
  OPEN: [
    { to: 'REMEDIATION', label: 'Start remediation' },
    { to: 'RISK_ACCEPTED', label: 'Accept the risk' },
  ],
  REMEDIATION: [
    { to: 'RETEST', label: 'Ready for retest' },
    { to: 'RISK_ACCEPTED', label: 'Accept the risk' },
  ],
  RETEST: [
    { to: 'CLOSED', label: 'Close (needs a passed retest)' },
    { to: 'REMEDIATION', label: 'Back to remediation' },
    { to: 'RISK_ACCEPTED', label: 'Accept the risk' },
  ],
  CLOSED: [],
  RISK_ACCEPTED: [],
};
