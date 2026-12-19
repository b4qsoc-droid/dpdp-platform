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
