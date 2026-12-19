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

export const INCIDENT_STATUS_LABEL_KEY: Record<string, string> = {
  REPORTED: 'governance.breach.status.REPORTED',
  TRIAGE: 'governance.breach.status.TRIAGE',
  CONFIRMED_BREACH: 'governance.breach.status.CONFIRMED_BREACH',
  NOT_A_BREACH: 'governance.breach.status.NOT_A_BREACH',
  CONTAINED: 'governance.breach.status.CONTAINED',
  NOTIFYING: 'governance.breach.status.NOTIFYING',
  CLOSED: 'governance.breach.status.CLOSED',
};

export const INCIDENT_NEXT: Record<
  string,
  { to: string; labelKey: string; needsReason?: boolean }[]
> = {
  REPORTED: [{ to: 'TRIAGE', labelKey: 'governance.breach.move.REPORTED.TRIAGE' }],
  TRIAGE: [
    { to: 'CONFIRMED_BREACH', labelKey: 'governance.breach.move.TRIAGE.CONFIRMED_BREACH' },
    {
      to: 'NOT_A_BREACH',
      labelKey: 'governance.breach.move.TRIAGE.NOT_A_BREACH',
      needsReason: true,
    },
  ],
  CONFIRMED_BREACH: [
    { to: 'CONTAINED', labelKey: 'governance.breach.move.CONFIRMED_BREACH.CONTAINED' },
  ],
  CONTAINED: [{ to: 'NOTIFYING', labelKey: 'governance.breach.move.CONTAINED.NOTIFYING' }],
  NOTIFYING: [{ to: 'CLOSED', labelKey: 'governance.breach.move.NOTIFYING.CLOSED' }],
  NOT_A_BREACH: [{ to: 'CLOSED', labelKey: 'governance.breach.move.NOT_A_BREACH.CLOSED' }],
  CLOSED: [],
};

export const AUDIENCE_LABEL_KEY: Record<string, string> = {
  DATA_PRINCIPALS: 'governance.breach.audience.DATA_PRINCIPALS',
  DATA_PROTECTION_BOARD: 'governance.breach.audience.DATA_PROTECTION_BOARD',
  CERT_IN: 'governance.breach.audience.CERT_IN',
  OTHER_AUTHORITY: 'governance.breach.audience.OTHER_AUTHORITY',
  DATA_FIDUCIARY_CLIENT: 'governance.breach.audience.DATA_FIDUCIARY_CLIENT',
};

export const NOTIFICATION_KIND_LABEL_KEY: Record<string, string> = {
  INTIMATION: 'governance.breach.kind.INTIMATION',
  DETAILED_REPORT: 'governance.breach.kind.DETAILED_REPORT',
  UPDATE: 'governance.breach.kind.UPDATE',
};

export const NOTIFICATION_STATUS_LABEL_KEY: Record<string, string> = {
  DRAFT: 'governance.breach.notificationStatus.DRAFT',
  APPROVED: 'governance.breach.notificationStatus.APPROVED',
  SENT: 'governance.breach.notificationStatus.SENT',
  FAILED: 'governance.breach.notificationStatus.FAILED',
};

export const SEVERITY_LABEL_KEY: Record<string, string> = {
  LOW: 'governance.breach.severity.LOW',
  MEDIUM: 'governance.breach.severity.MEDIUM',
  HIGH: 'governance.breach.severity.HIGH',
  CRITICAL: 'governance.breach.severity.CRITICAL',
};

// ---- Retention and legal holds (M22) -------------------------------------------------------------

export const RETENTION_TRIGGER_LABEL_KEY: Record<string, string> = {
  FROM_COLLECTION: 'governance.retention.trigger.FROM_COLLECTION',
  PURPOSE_COMPLETION: 'governance.retention.trigger.PURPOSE_COMPLETION',
  LAST_INTERACTION: 'governance.retention.trigger.LAST_INTERACTION',
  CONTRACT_END: 'governance.retention.trigger.CONTRACT_END',
  CONSENT_WITHDRAWAL: 'governance.retention.trigger.CONSENT_WITHDRAWAL',
  STATUTORY_PERIOD: 'governance.retention.trigger.STATUTORY_PERIOD',
  MANUAL_REVIEW: 'governance.retention.trigger.MANUAL_REVIEW',
};

// ---- Erasure (M23) -------------------------------------------------------------------------------

export const ERASURE_SOURCE_LABEL_KEY: Record<string, string> = {
  RETENTION_REVIEW: 'governance.erasure.source.RETENTION_REVIEW',
  PRIVACY_REQUEST: 'governance.erasure.source.PRIVACY_REQUEST',
  CONSENT_WITHDRAWAL: 'governance.erasure.source.CONSENT_WITHDRAWAL',
  MANUAL: 'governance.erasure.source.MANUAL',
};

// ---- Vendors (M24) -------------------------------------------------------------------------------

export const VENDOR_ROLE_LABEL_KEY: Record<string, string> = {
  DATA_PROCESSOR: 'governance.vendors.role.DATA_PROCESSOR',
  DATA_FIDUCIARY: 'governance.vendors.role.DATA_FIDUCIARY',
  NO_PERSONAL_DATA: 'governance.vendors.role.NO_PERSONAL_DATA',
};

export const VENDOR_STATUS_LABEL_KEY: Record<string, string> = {
  PROPOSED: 'governance.vendors.status.PROPOSED',
  ACTIVE: 'governance.vendors.status.ACTIVE',
  UNDER_REVIEW: 'governance.vendors.status.UNDER_REVIEW',
  OFFBOARDED: 'governance.vendors.status.OFFBOARDED',
};

export const VENDOR_NEXT: Record<
  string,
  { to: string; labelKey: string; needsReason?: boolean }[]
> = {
  PROPOSED: [
    { to: 'ACTIVE', labelKey: 'governance.vendors.move.PROPOSED.ACTIVE' },
    { to: 'OFFBOARDED', labelKey: 'governance.vendors.move.PROPOSED.OFFBOARDED' },
  ],
  ACTIVE: [
    { to: 'UNDER_REVIEW', labelKey: 'governance.vendors.move.ACTIVE.UNDER_REVIEW' },
    { to: 'OFFBOARDED', labelKey: 'governance.vendors.move.ACTIVE.OFFBOARDED' },
  ],
  UNDER_REVIEW: [
    { to: 'ACTIVE', labelKey: 'governance.vendors.move.UNDER_REVIEW.ACTIVE' },
    { to: 'OFFBOARDED', labelKey: 'governance.vendors.move.UNDER_REVIEW.OFFBOARDED' },
  ],
  OFFBOARDED: [],
};

export const DUE_DILIGENCE_LABEL_KEY: Record<string, string> = {
  NOT_STARTED: 'governance.vendors.dueDiligence.NOT_STARTED',
  IN_PROGRESS: 'governance.vendors.dueDiligence.IN_PROGRESS',
  SATISFACTORY: 'governance.vendors.dueDiligence.SATISFACTORY',
  CONCERNS: 'governance.vendors.dueDiligence.CONCERNS',
  UNSATISFACTORY: 'governance.vendors.dueDiligence.UNSATISFACTORY',
};

// ---- Audits and findings (M30) -------------------------------------------------------------------

export const AUDIT_STATUS_LABEL_KEY: Record<string, string> = {
  PLANNED: 'governance.audits.status.PLANNED',
  FIELDWORK: 'governance.audits.status.FIELDWORK',
  REPORTING: 'governance.audits.status.REPORTING',
  CLOSED: 'governance.audits.status.CLOSED',
};

export const FINDING_STATUS_LABEL_KEY: Record<string, string> = {
  OPEN: 'governance.audits.findingStatus.OPEN',
  REMEDIATION: 'governance.audits.findingStatus.REMEDIATION',
  RETEST: 'governance.audits.findingStatus.RETEST',
  CLOSED: 'governance.audits.findingStatus.CLOSED',
  RISK_ACCEPTED: 'governance.audits.findingStatus.RISK_ACCEPTED',
};

export const FINDING_NEXT: Record<
  string,
  { to: string; labelKey: string; needsReason?: boolean }[]
> = {
  OPEN: [
    { to: 'REMEDIATION', labelKey: 'governance.audits.move.OPEN.REMEDIATION' },
    { to: 'RISK_ACCEPTED', labelKey: 'governance.audits.move.OPEN.RISK_ACCEPTED' },
  ],
  REMEDIATION: [
    { to: 'RETEST', labelKey: 'governance.audits.move.REMEDIATION.RETEST' },
    { to: 'RISK_ACCEPTED', labelKey: 'governance.audits.move.REMEDIATION.RISK_ACCEPTED' },
  ],
  RETEST: [
    { to: 'CLOSED', labelKey: 'governance.audits.move.RETEST.CLOSED' },
    { to: 'REMEDIATION', labelKey: 'governance.audits.move.RETEST.REMEDIATION' },
    { to: 'RISK_ACCEPTED', labelKey: 'governance.audits.move.RETEST.RISK_ACCEPTED' },
  ],
  CLOSED: [],
  RISK_ACCEPTED: [],
};

/** The moves the audit state machine allows (the API checks them again). Closing needs the approve permission. */
export const AUDIT_NEXT: Record<string, { to: string; labelKey: string }[]> = {
  PLANNED: [{ to: 'FIELDWORK', labelKey: 'governance.audits.auditMove.PLANNED.FIELDWORK' }],
  FIELDWORK: [{ to: 'REPORTING', labelKey: 'governance.audits.auditMove.FIELDWORK.REPORTING' }],
  REPORTING: [
    { to: 'FIELDWORK', labelKey: 'governance.audits.auditMove.REPORTING.FIELDWORK' },
    { to: 'CLOSED', labelKey: 'governance.audits.auditMove.REPORTING.CLOSED' },
  ],
  CLOSED: [],
};

/** A finding can be edited until it is closed or its risk is accepted. */
export const FINDING_EDITABLE = (status: string) =>
  status !== 'CLOSED' && status !== 'RISK_ACCEPTED';
