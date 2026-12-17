-- CreateEnum
CREATE TYPE "ActorType" AS ENUM ('USER', 'PLATFORM_STAFF', 'API_KEY', 'WEB_SDK', 'DATA_PRINCIPAL', 'SYSTEM');

-- CreateEnum
CREATE TYPE "Priority" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');

-- CreateEnum
CREATE TYPE "Severity" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PlatformRole" AS ENUM ('SUPER_ADMIN', 'OPERATOR', 'SUPPORT');

-- CreateEnum
CREATE TYPE "AgreementType" AS ENUM ('TERMS_OF_SERVICE', 'DATA_PROCESSING_AGREEMENT', 'PLATFORM_PRIVACY_NOTICE', 'ACCEPTABLE_USE_POLICY');

-- CreateEnum
CREATE TYPE "TenantStatus" AS ENUM ('PENDING_VERIFICATION', 'PROVISIONED', 'CONFIGURING', 'ACTIVE', 'SUSPENDED', 'OFFBOARDING', 'CLOSED');

-- CreateEnum
CREATE TYPE "MembershipRole" AS ENUM ('CLIENT_ADMIN', 'PRIVACY_OFFICER', 'CONSULTANT', 'DEPARTMENT_OWNER', 'AUDITOR');

-- CreateEnum
CREATE TYPE "MembershipStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'REVOKED');

-- CreateEnum
CREATE TYPE "MembershipScopeType" AS ENUM ('DEPARTMENT', 'MODULE', 'AUDIT', 'ASSESSMENT');

-- CreateEnum
CREATE TYPE "InvitationStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "SubscriptionStatus" AS ENUM ('TRIALING', 'ACTIVE', 'EXPIRED', 'SUSPENDED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "SupportAccessStatus" AS ENUM ('REQUESTED', 'APPROVED', 'DENIED', 'REVOKED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "ApplicationEnvironment" AS ENUM ('DEVELOPMENT', 'STAGING', 'PRODUCTION');

-- CreateEnum
CREATE TYPE "ApplicationStatus" AS ENUM ('ACTIVE', 'DISABLED');

-- CreateEnum
CREATE TYPE "DomainVerificationMethod" AS ENUM ('DNS_TXT', 'HTTP_FILE');

-- CreateEnum
CREATE TYPE "DomainStatus" AS ENUM ('PENDING', 'VERIFIED', 'FAILED', 'REVOKED');

-- CreateEnum
CREATE TYPE "LawfulGround" AS ENUM ('CONSENT', 'LEGITIMATE_USE');

-- CreateEnum
CREATE TYPE "LegitimateUseClause" AS ENUM ('S7_A', 'S7_B', 'S7_C', 'S7_D', 'S7_E', 'S7_F', 'S7_G', 'S7_H', 'S7_I');

-- CreateEnum
CREATE TYPE "PurposeStatus" AS ENUM ('ACTIVE', 'RETIRED');

-- CreateEnum
CREATE TYPE "PurposeVersionStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'RETIRED');

-- CreateEnum
CREATE TYPE "NoticeChannel" AS ENUM ('WEB', 'MOBILE_APP', 'EMAIL', 'SMS', 'PAPER', 'IN_PERSON', 'OTHER');

-- CreateEnum
CREATE TYPE "NoticeVersionStatus" AS ENUM ('DRAFT', 'APPROVED', 'PUBLISHED', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "ConsentDecision" AS ENUM ('GRANTED', 'DECLINED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "ConsentSource" AS ENUM ('WEB_SDK', 'SERVER_API', 'PRIVACY_CENTRE', 'ADMIN_ENTRY', 'LEGACY_IMPORT');

-- CreateEnum
CREATE TYPE "ImportStatus" AS ENUM ('UPLOADED', 'VALIDATING', 'VALIDATED', 'APPROVED', 'IMPORTED', 'FAILED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ProcessingDecisionResult" AS ENUM ('ALLOW', 'DENY', 'REVIEW');

-- CreateEnum
CREATE TYPE "TrackerType" AS ENUM ('COOKIE', 'SCRIPT', 'PIXEL', 'LOCAL_STORAGE', 'OTHER');

-- CreateEnum
CREATE TYPE "ScanType" AS ENUM ('COOKIE', 'WEBSITE');

-- CreateEnum
CREATE TYPE "ScanStatus" AS ENUM ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "Confidence" AS ENUM ('LOW', 'MEDIUM', 'HIGH');

-- CreateEnum
CREATE TYPE "GuardianPrincipalType" AS ENUM ('CHILD', 'PERSON_WITH_DISABILITY');

-- CreateEnum
CREATE TYPE "VerificationStatus" AS ENUM ('PENDING', 'VERIFIED', 'FAILED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "PrivacyRequestType" AS ENUM ('ACCESS', 'CORRECTION', 'COMPLETION', 'UPDATING', 'ERASURE', 'NOMINATION');

-- CreateEnum
CREATE TYPE "PrivacyRequestStatus" AS ENUM ('RECEIVED', 'IDENTITY_PENDING', 'VERIFIED', 'ASSIGNED', 'IN_PROGRESS', 'ACTION_APPROVED', 'REFUSED', 'RESPONDED', 'CLOSED');

-- CreateEnum
CREATE TYPE "RequestChannel" AS ENUM ('PRIVACY_CENTRE', 'EMAIL', 'API', 'PHONE', 'POST', 'IN_PERSON');

-- CreateEnum
CREATE TYPE "IdentityVerificationMethod" AS ENUM ('EMAIL_OTP', 'PHONE_OTP', 'AUTHENTICATED_ACCOUNT', 'DOCUMENT_REVIEW', 'MANUAL_OTHER');

-- CreateEnum
CREATE TYPE "CommunicationDirection" AS ENUM ('INBOUND', 'OUTBOUND');

-- CreateEnum
CREATE TYPE "NominationStatus" AS ENUM ('ACTIVE', 'REVOKED', 'INVOKED');

-- CreateEnum
CREATE TYPE "GrievanceStatus" AS ENUM ('RECEIVED', 'ASSIGNED', 'IN_PROGRESS', 'RESOLVED', 'ESCALATED', 'CLOSED');

-- CreateEnum
CREATE TYPE "DataAssetType" AS ENUM ('APPLICATION', 'DATABASE', 'FILE_STORE', 'SAAS_SERVICE', 'DEVICE', 'PAPER_RECORDS', 'OTHER');

-- CreateEnum
CREATE TYPE "RecordStatus" AS ENUM ('ACTIVE', 'RETIRED');

-- CreateEnum
CREATE TYPE "ReviewableStatus" AS ENUM ('DRAFT', 'IN_REVIEW', 'APPROVED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "RecipientType" AS ENUM ('DATA_PROCESSOR', 'DATA_FIDUCIARY', 'GOVERNMENT_AUTHORITY', 'INTERNAL_TEAM', 'OTHER');

-- CreateEnum
CREATE TYPE "RetentionTrigger" AS ENUM ('FROM_COLLECTION', 'PURPOSE_COMPLETION', 'LAST_INTERACTION', 'CONTRACT_END', 'CONSENT_WITHDRAWAL', 'STATUTORY_PERIOD', 'MANUAL_REVIEW');

-- CreateEnum
CREATE TYPE "LegalHoldStatus" AS ENUM ('ACTIVE', 'RELEASED');

-- CreateEnum
CREATE TYPE "DeletionSource" AS ENUM ('RETENTION_REVIEW', 'PRIVACY_REQUEST', 'CONSENT_WITHDRAWAL', 'MANUAL');

-- CreateEnum
CREATE TYPE "DeletionTaskStatus" AS ENUM ('PENDING_REVIEW', 'BLOCKED_BY_HOLD', 'AWAITING_ADVANCE_NOTICE', 'APPROVED', 'IN_PROGRESS', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "VendorRole" AS ENUM ('DATA_PROCESSOR', 'DATA_FIDUCIARY', 'NO_PERSONAL_DATA');

-- CreateEnum
CREATE TYPE "VendorStatus" AS ENUM ('PROPOSED', 'ACTIVE', 'UNDER_REVIEW', 'OFFBOARDED');

-- CreateEnum
CREATE TYPE "DueDiligenceStatus" AS ENUM ('NOT_STARTED', 'IN_PROGRESS', 'SATISFACTORY', 'CONCERNS', 'UNSATISFACTORY');

-- CreateEnum
CREATE TYPE "ContractType" AS ENUM ('DATA_PROCESSING_AGREEMENT', 'MASTER_SERVICES_AGREEMENT', 'STATEMENT_OF_WORK', 'NON_DISCLOSURE_AGREEMENT', 'OTHER');

-- CreateEnum
CREATE TYPE "RiskStatus" AS ENUM ('IDENTIFIED', 'ASSESSED', 'TREATING', 'ACCEPTED', 'CLOSED');

-- CreateEnum
CREATE TYPE "RiskTreatment" AS ENUM ('MITIGATE', 'ACCEPT', 'TRANSFER', 'AVOID');

-- CreateEnum
CREATE TYPE "DpiaStatus" AS ENUM ('SCHEDULED', 'IN_PROGRESS', 'IN_REVIEW', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "IncidentStatus" AS ENUM ('REPORTED', 'TRIAGE', 'CONFIRMED_BREACH', 'NOT_A_BREACH', 'CONTAINED', 'NOTIFYING', 'CLOSED');

-- CreateEnum
CREATE TYPE "NotificationAudience" AS ENUM ('DATA_PRINCIPALS', 'DATA_PROTECTION_BOARD', 'CERT_IN', 'OTHER_AUTHORITY', 'DATA_FIDUCIARY_CLIENT');

-- CreateEnum
CREATE TYPE "IncidentNotificationKind" AS ENUM ('INTIMATION', 'DETAILED_REPORT', 'UPDATE');

-- CreateEnum
CREATE TYPE "IncidentNotificationStatus" AS ENUM ('DRAFT', 'APPROVED', 'SENT', 'FAILED');

-- CreateEnum
CREATE TYPE "CatalogueStatus" AS ENUM ('DRAFT', 'APPROVED', 'RETIRED');

-- CreateEnum
CREATE TYPE "AnswerType" AS ENUM ('BOOLEAN', 'SINGLE_CHOICE', 'MULTI_CHOICE', 'TEXT', 'NUMBER');

-- CreateEnum
CREATE TYPE "TemplateStatus" AS ENUM ('DRAFT', 'APPROVED', 'RETIRED');

-- CreateEnum
CREATE TYPE "AssessmentType" AS ENUM ('APPLICABILITY', 'DPDP_READINESS', 'GAP', 'RULE6_SAFEGUARDS');

-- CreateEnum
CREATE TYPE "AssessmentStatus" AS ENUM ('DRAFT', 'IN_PROGRESS', 'IN_REVIEW', 'COMPLETED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "ControlApplicability" AS ENUM ('UNDETERMINED', 'APPLICABLE', 'NOT_APPLICABLE_PROPOSED', 'NOT_APPLICABLE_APPROVED');

-- CreateEnum
CREATE TYPE "ControlStatus" AS ENUM ('UNKNOWN', 'GAP', 'PARTIAL', 'IN_REVIEW', 'VERIFIED', 'FAILED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "TaskStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'BLOCKED', 'DONE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "DocumentStatus" AS ENUM ('DRAFT', 'IN_REVIEW', 'APPROVED', 'PUBLISHED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "FilePurpose" AS ENUM ('EVIDENCE', 'DOCUMENT', 'CONSENT_IMPORT', 'DATA_IMPORT', 'REPORT', 'PRIVACY_RESPONSE', 'BRANDING');

-- CreateEnum
CREATE TYPE "FileScanStatus" AS ENUM ('PENDING', 'CLEAN', 'INFECTED', 'ERROR');

-- CreateEnum
CREATE TYPE "EvidenceType" AS ENUM ('FILE', 'URL', 'SYSTEM_RECORD', 'ATTESTATION', 'SCREENSHOT');

-- CreateEnum
CREATE TYPE "EvidenceStatus" AS ENUM ('SUBMITTED', 'IN_REVIEW', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "ReviewDecision" AS ENUM ('APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "AuditType" AS ENUM ('INTERNAL', 'EXTERNAL', 'SDF_INDEPENDENT');

-- CreateEnum
CREATE TYPE "AuditStatus" AS ENUM ('PLANNED', 'FIELDWORK', 'REPORTING', 'CLOSED');

-- CreateEnum
CREATE TYPE "FindingStatus" AS ENUM ('OPEN', 'REMEDIATION', 'RETEST', 'CLOSED', 'RISK_ACCEPTED');

-- CreateEnum
CREATE TYPE "LedgerType" AS ENUM ('AUDIT', 'CONSENT');

-- CreateEnum
CREATE TYPE "ReportType" AS ENUM ('READINESS', 'GAP_ASSESSMENT', 'ROPA', 'CONSENT_REGISTER', 'RIGHTS_REGISTER', 'GRIEVANCE_REGISTER', 'DELETION_REGISTER', 'BREACH_REGISTER', 'PROCESSOR_REGISTER', 'EVIDENCE_TRACKER', 'CONTROL_MATRIX', 'AUDIT_LOG');

-- CreateEnum
CREATE TYPE "ReportFormat" AS ENUM ('CSV', 'PDF', 'JSON');

-- CreateEnum
CREATE TYPE "IntegrationProvider" AS ENUM ('SMTP', 'MICROSOFT_365', 'GITHUB', 'JIRA', 'CUSTOM');

-- CreateEnum
CREATE TYPE "IntegrationStatus" AS ENUM ('DRAFT', 'ACTIVE', 'ERROR', 'DISABLED');

-- CreateEnum
CREATE TYPE "CredentialPurpose" AS ENUM ('INTEGRATION_TOKEN', 'INTEGRATION_REFRESH_TOKEN', 'WEBHOOK_SIGNING_SECRET', 'SMTP_PASSWORD');

-- CreateEnum
CREATE TYPE "WebhookEndpointStatus" AS ENUM ('ACTIVE', 'DISABLED', 'FAILING');

-- CreateEnum
CREATE TYPE "WebhookDeliveryStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'RETRYING', 'FAILED', 'DEAD_LETTERED');

-- CreateEnum
CREATE TYPE "NotificationChannel" AS ENUM ('EMAIL', 'IN_APP');

-- CreateEnum
CREATE TYPE "NotificationStatus" AS ENUM ('QUEUED', 'SENDING', 'SENT', 'FAILED', 'CANCELLED');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "email_verified" BOOLEAN NOT NULL DEFAULT false,
    "image" TEXT,
    "two_factor_enabled" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "ip_address" TEXT,
    "user_agent" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounts" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "account_id" TEXT NOT NULL,
    "provider_id" TEXT NOT NULL,
    "access_token" TEXT,
    "refresh_token" TEXT,
    "id_token" TEXT,
    "access_token_expires_at" TIMESTAMP(3),
    "refresh_token_expires_at" TIMESTAMP(3),
    "scope" TEXT,
    "password" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "verifications" (
    "id" UUID NOT NULL,
    "identifier" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "verifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "two_factors" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "secret" TEXT NOT NULL,
    "backup_codes" TEXT NOT NULL,

    CONSTRAINT "two_factors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_staff" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" "PlatformRole" NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "platform_staff_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_audit_events" (
    "id" UUID NOT NULL,
    "seq" BIGINT NOT NULL DEFAULT 0,
    "actor_type" "ActorType" NOT NULL,
    "actor_id" UUID,
    "action" TEXT NOT NULL,
    "target_type" TEXT,
    "target_id" TEXT,
    "tenant_ref" UUID,
    "request_id" TEXT,
    "ip_hash" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "prev_hash" TEXT NOT NULL DEFAULT '',
    "hash" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "platform_audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "plans" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "is_trial" BOOLEAN NOT NULL DEFAULT false,
    "trial_days" INTEGER,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "plan_entitlements" (
    "id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "feature_key" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "limit_value" INTEGER,

    CONSTRAINT "plan_entitlements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agreement_documents" (
    "id" UUID NOT NULL,
    "type" "AgreementType" NOT NULL,
    "version" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "content_hash" TEXT NOT NULL,
    "object_key" TEXT,
    "effective_at" TIMESTAMP(3) NOT NULL,
    "approved_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agreement_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "terms_acceptances" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "agreement_document_id" UUID NOT NULL,
    "accepted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ip_hash" TEXT,
    "user_agent_hash" TEXT,

    CONSTRAINT "terms_acceptances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenants" (
    "id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" "TenantStatus" NOT NULL DEFAULT 'PENDING_VERIFICATION',
    "provisioning_key" TEXT NOT NULL,
    "created_by_id" UUID NOT NULL,
    "suspended_at" TIMESTAMP(3),
    "suspended_reason" TEXT,
    "offboarding_at" TIMESTAMP(3),
    "closed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tenants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_profiles" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "legal_name" TEXT NOT NULL,
    "registration_number" TEXT,
    "industry" TEXT,
    "country_code" TEXT NOT NULL DEFAULT 'IN',
    "registered_address" TEXT,
    "default_locale" TEXT NOT NULL DEFAULT 'en-IN',
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    "privacy_contact_name" TEXT,
    "privacy_contact_email" TEXT,
    "privacy_contact_phone" TEXT,
    "grievance_sla_days" INTEGER NOT NULL DEFAULT 30,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tenant_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_languages" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "locale" TEXT NOT NULL,
    "is_approved" BOOLEAN NOT NULL DEFAULT false,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_languages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "departments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "owner_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "departments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "memberships" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" "MembershipRole" NOT NULL,
    "status" "MembershipStatus" NOT NULL DEFAULT 'ACTIVE',
    "invited_by_id" UUID,
    "revoked_by_id" UUID,
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "memberships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "membership_scopes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "scope_type" "MembershipScopeType" NOT NULL,
    "scope_value" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3),
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "membership_scopes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invitations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "role" "MembershipRole" NOT NULL,
    "token_hash" TEXT NOT NULL,
    "status" "InvitationStatus" NOT NULL DEFAULT 'PENDING',
    "scopes" JSONB NOT NULL DEFAULT '[]',
    "expires_at" TIMESTAMP(3) NOT NULL,
    "invited_by_id" UUID NOT NULL,
    "accepted_at" TIMESTAMP(3),
    "accepted_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invitations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_agreements" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "agreement_document_id" UUID NOT NULL,
    "accepted_by_id" UUID NOT NULL,
    "accepted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_agreements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscriptions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "status" "SubscriptionStatus" NOT NULL,
    "starts_at" TIMESTAMP(3) NOT NULL,
    "trial_ends_at" TIMESTAMP(3),
    "current_period_end" TIMESTAMP(3),
    "cancelled_at" TIMESTAMP(3),
    "activated_by_id" UUID,
    "external_ref" TEXT,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "entitlement_overrides" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "feature_key" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "limit_value" INTEGER,
    "reason" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3),
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "entitlement_overrides_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "usage_counters" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "metric" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "value" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "usage_counters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "support_access_grants" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "staff_user_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "allow_write" BOOLEAN NOT NULL DEFAULT false,
    "status" "SupportAccessStatus" NOT NULL DEFAULT 'REQUESTED',
    "requested_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by_id" UUID,
    "decided_at" TIMESTAMP(3),
    "starts_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),

    CONSTRAINT "support_access_grants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "applications" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "environment" "ApplicationEnvironment" NOT NULL,
    "status" "ApplicationStatus" NOT NULL DEFAULT 'ACTIVE',
    "site_key" TEXT NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "application_domains" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "hostname" TEXT NOT NULL,
    "method" "DomainVerificationMethod" NOT NULL,
    "verification_token_hash" TEXT NOT NULL,
    "status" "DomainStatus" NOT NULL DEFAULT 'PENDING',
    "verified_at" TIMESTAMP(3),
    "last_checked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "application_domains_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "api_keys" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "application_id" UUID,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "secret_hash" TEXT NOT NULL,
    "scopes" TEXT[],
    "expires_at" TIMESTAMP(3),
    "last_used_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "revoked_by_id" UUID,
    "rotated_from_id" UUID,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "api_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "data_elements" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "classification_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "data_elements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purposes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "status" "PurposeStatus" NOT NULL DEFAULT 'ACTIVE',
    "owner_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "purposes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purpose_versions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "purpose_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "lawful_ground" "LawfulGround" NOT NULL,
    "legitimate_use_clause" "LegitimateUseClause",
    "ground_rationale" TEXT,
    "retention_summary" TEXT,
    "status" "PurposeVersionStatus" NOT NULL DEFAULT 'DRAFT',
    "created_by_id" UUID NOT NULL,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "purpose_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purpose_version_data_elements" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "purpose_version_id" UUID NOT NULL,
    "data_element_id" UUID NOT NULL,

    CONSTRAINT "purpose_version_data_elements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notices" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "application_id" UUID,
    "name" TEXT NOT NULL,
    "channel" "NoticeChannel" NOT NULL,
    "is_legacy_notice" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notice_versions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "notice_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "locale" TEXT NOT NULL,
    "status" "NoticeVersionStatus" NOT NULL DEFAULT 'DRAFT',
    "title" TEXT NOT NULL,
    "content" JSONB NOT NULL,
    "content_hash" TEXT,
    "created_by_id" UUID NOT NULL,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMP(3),
    "published_by_id" UUID,
    "published_at" TIMESTAMP(3),
    "superseded_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notice_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notice_version_purposes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "notice_version_id" UUID NOT NULL,
    "purpose_version_id" UUID NOT NULL,
    "is_optional" BOOLEAN NOT NULL DEFAULT true,
    "display_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "notice_version_purposes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subjects" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "ref_type" TEXT NOT NULL,
    "ref_hash" TEXT NOT NULL,
    "first_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subjects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consent_receipts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "receipt_number" TEXT NOT NULL,
    "subject_id" UUID NOT NULL,
    "application_id" UUID,
    "notice_version_id" UUID,
    "source" "ConsentSource" NOT NULL,
    "summary" JSONB NOT NULL,
    "receipt_hash" TEXT NOT NULL,
    "issued_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consent_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consent_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "subject_id" UUID NOT NULL,
    "purpose_id" UUID NOT NULL,
    "purpose_version_id" UUID NOT NULL,
    "notice_version_id" UUID,
    "application_id" UUID,
    "receipt_id" UUID,
    "import_batch_id" UUID,
    "decision" "ConsentDecision" NOT NULL,
    "source" "ConsentSource" NOT NULL,
    "actor_type" "ActorType" NOT NULL,
    "actor_id" UUID,
    "occurred_at" TIMESTAMP(3) NOT NULL,
    "recorded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "idempotency_key" TEXT NOT NULL,
    "ip_hash" TEXT,
    "user_agent_hash" TEXT,
    "seq" BIGINT NOT NULL DEFAULT 0,
    "prev_hash" TEXT NOT NULL DEFAULT '',
    "hash" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "consent_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consent_states" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "subject_id" UUID NOT NULL,
    "purpose_id" UUID NOT NULL,
    "decision" "ConsentDecision" NOT NULL,
    "last_event_id" UUID NOT NULL,
    "decided_at" TIMESTAMP(3) NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consent_states_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consent_import_batches" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "application_id" UUID,
    "source_file_id" UUID,
    "provenance" TEXT NOT NULL,
    "status" "ImportStatus" NOT NULL DEFAULT 'UPLOADED',
    "row_count" INTEGER NOT NULL DEFAULT 0,
    "accepted_count" INTEGER NOT NULL DEFAULT 0,
    "rejected_count" INTEGER NOT NULL DEFAULT 0,
    "validation_report" JSONB,
    "uploaded_by_id" UUID NOT NULL,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consent_import_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "processing_decisions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "api_key_id" UUID,
    "subject_id" UUID,
    "purpose_id" UUID NOT NULL,
    "consent_event_id" UUID,
    "result" "ProcessingDecisionResult" NOT NULL,
    "reason_code" TEXT NOT NULL,
    "decided_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "processing_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cookie_categories" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "is_essential" BOOLEAN NOT NULL DEFAULT false,
    "purpose_id" UUID,
    "display_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cookie_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trackers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "category_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "provider" TEXT,
    "type" "TrackerType" NOT NULL,
    "pattern" TEXT NOT NULL,
    "description" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "trackers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scan_runs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "type" "ScanType" NOT NULL,
    "status" "ScanStatus" NOT NULL DEFAULT 'QUEUED',
    "target_url" TEXT NOT NULL,
    "authorised_by_id" UUID NOT NULL,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "summary" JSONB,
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scan_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scan_findings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "scan_run_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "domain" TEXT,
    "confidence" "Confidence" NOT NULL,
    "details" JSONB NOT NULL DEFAULT '{}',
    "mapped_tracker_id" UUID,
    "observed_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scan_findings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "guardian_verifications" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "principal_subject_id" UUID NOT NULL,
    "guardian_subject_id" UUID,
    "principal_type" "GuardianPrincipalType" NOT NULL,
    "method" TEXT NOT NULL,
    "status" "VerificationStatus" NOT NULL DEFAULT 'PENDING',
    "verified_at" TIMESTAMP(3),
    "verified_by_id" UUID,
    "evidence_id" UUID,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "guardian_verifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "privacy_centres" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "branding" JSONB NOT NULL DEFAULT '{}',
    "is_published" BOOLEAN NOT NULL DEFAULT false,
    "published_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "privacy_centres_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "privacy_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "reference" TEXT NOT NULL,
    "type" "PrivacyRequestType" NOT NULL,
    "status" "PrivacyRequestStatus" NOT NULL DEFAULT 'RECEIVED',
    "channel" "RequestChannel" NOT NULL,
    "subject_id" UUID,
    "requester_name_enc" BYTEA,
    "requester_email_enc" BYTEA,
    "requester_email_hash" TEXT,
    "requester_phone_enc" BYTEA,
    "details_enc" BYTEA,
    "nomination_id" UUID,
    "assignee_user_id" UUID,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "verified_at" TIMESTAMP(3),
    "due_at" TIMESTAMP(3),
    "responded_at" TIMESTAMP(3),
    "closed_at" TIMESTAMP(3),
    "refusal_reason" TEXT,
    "is_escalated" BOOLEAN NOT NULL DEFAULT false,
    "reopen_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "privacy_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "privacy_request_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "from_status" "PrivacyRequestStatus",
    "to_status" "PrivacyRequestStatus" NOT NULL,
    "event_type" TEXT NOT NULL,
    "actor_type" "ActorType" NOT NULL,
    "actor_id" UUID,
    "note" TEXT,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "privacy_request_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "privacy_request_actions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "action_type" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "performed_by_id" UUID NOT NULL,
    "performed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "evidence_id" UUID,

    CONSTRAINT "privacy_request_actions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "identity_verifications" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "method" "IdentityVerificationMethod" NOT NULL,
    "status" "VerificationStatus" NOT NULL DEFAULT 'PENDING',
    "challenge_hash" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMP(3),
    "verified_at" TIMESTAMP(3),
    "verified_by_id" UUID,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "identity_verifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "communications" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "privacy_request_id" UUID,
    "grievance_id" UUID,
    "direction" "CommunicationDirection" NOT NULL,
    "channel" "RequestChannel" NOT NULL,
    "subject_line" TEXT NOT NULL,
    "body_enc" BYTEA,
    "file_object_id" UUID,
    "notification_id" UUID,
    "created_by_id" UUID,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "communications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "nominations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "subject_id" UUID NOT NULL,
    "nominee_name_enc" BYTEA NOT NULL,
    "nominee_contact_enc" BYTEA NOT NULL,
    "relationship" TEXT,
    "status" "NominationStatus" NOT NULL DEFAULT 'ACTIVE',
    "effective_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMP(3),
    "created_via_request_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "nominations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "grievances" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "reference" TEXT NOT NULL,
    "status" "GrievanceStatus" NOT NULL DEFAULT 'RECEIVED',
    "channel" "RequestChannel" NOT NULL,
    "category" TEXT,
    "subject_id" UUID,
    "complainant_email_enc" BYTEA,
    "complainant_email_hash" TEXT,
    "description_enc" BYTEA,
    "privacy_request_id" UUID,
    "assignee_user_id" UUID,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "due_at" TIMESTAMP(3) NOT NULL,
    "resolved_at" TIMESTAMP(3),
    "closed_at" TIMESTAMP(3),
    "resolution_summary" TEXT,
    "is_escalated" BOOLEAN NOT NULL DEFAULT false,
    "escalated_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "grievances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "grievance_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "grievance_id" UUID NOT NULL,
    "from_status" "GrievanceStatus",
    "to_status" "GrievanceStatus" NOT NULL,
    "event_type" TEXT NOT NULL,
    "actor_type" "ActorType" NOT NULL,
    "actor_id" UUID,
    "note" TEXT,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "grievance_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "classifications" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "risk_level" "Severity" NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "classifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "data_assets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "asset_type" "DataAssetType" NOT NULL,
    "description" TEXT,
    "source" TEXT,
    "department_id" UUID,
    "owner_user_id" UUID,
    "classification_id" UUID,
    "hosting_vendor_id" UUID,
    "storage_location" TEXT,
    "hosting_country_code" TEXT,
    "safeguards" TEXT,
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "data_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "data_asset_elements" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "data_asset_id" UUID NOT NULL,
    "data_element_id" UUID NOT NULL,

    CONSTRAINT "data_asset_elements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "processing_activities" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "purpose_id" UUID,
    "lawful_ground" "LawfulGround" NOT NULL,
    "legitimate_use_clause" "LegitimateUseClause",
    "ground_rationale" TEXT,
    "data_principal_categories" TEXT[],
    "involves_children_data" BOOLEAN NOT NULL DEFAULT false,
    "involves_cross_border" BOOLEAN NOT NULL DEFAULT false,
    "cross_border_country_codes" TEXT[],
    "department_id" UUID,
    "owner_user_id" UUID,
    "retention_rule_id" UUID,
    "status" "ReviewableStatus" NOT NULL DEFAULT 'DRAFT',
    "approved_by_id" UUID,
    "approved_at" TIMESTAMP(3),
    "next_review_at" TIMESTAMP(3),
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "processing_activities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "processing_activity_elements" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "processing_activity_id" UUID NOT NULL,
    "data_element_id" UUID NOT NULL,

    CONSTRAINT "processing_activity_elements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "processing_activity_assets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "processing_activity_id" UUID NOT NULL,
    "data_asset_id" UUID NOT NULL,

    CONSTRAINT "processing_activity_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "processing_activity_recipients" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "processing_activity_id" UUID NOT NULL,
    "recipient_id" UUID NOT NULL,

    CONSTRAINT "processing_activity_recipients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recipients" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "recipient_type" "RecipientType" NOT NULL,
    "vendor_id" UUID,
    "country_code" TEXT,
    "description" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "recipients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "data_flows" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "source_asset_id" UUID NOT NULL,
    "destination_asset_id" UUID,
    "recipient_id" UUID,
    "processing_activity_id" UUID,
    "data_description" TEXT NOT NULL,
    "transfer_method" TEXT,
    "frequency" TEXT,
    "is_cross_border" BOOLEAN NOT NULL DEFAULT false,
    "destination_country_code" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "data_flows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "retention_rules" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "trigger" "RetentionTrigger" NOT NULL,
    "retention_period_days" INTEGER,
    "legal_basis" TEXT NOT NULL,
    "minimum_retention_note" TEXT,
    "requires_advance_notice" BOOLEAN NOT NULL DEFAULT false,
    "advance_notice_hours" INTEGER,
    "review_interval_days" INTEGER,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "retention_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "legal_holds" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "LegalHoldStatus" NOT NULL DEFAULT 'ACTIVE',
    "subject_id" UUID,
    "data_asset_id" UUID,
    "processing_activity_id" UUID,
    "scope_description" TEXT,
    "starts_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "released_at" TIMESTAMP(3),
    "created_by_id" UUID NOT NULL,
    "released_by_id" UUID,

    CONSTRAINT "legal_holds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deletion_tasks" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "source" "DeletionSource" NOT NULL,
    "status" "DeletionTaskStatus" NOT NULL DEFAULT 'PENDING_REVIEW',
    "retention_rule_id" UUID,
    "privacy_request_id" UUID,
    "subject_id" UUID,
    "data_asset_id" UUID,
    "vendor_id" UUID,
    "parent_task_id" UUID,
    "scope_description" TEXT NOT NULL,
    "due_at" TIMESTAMP(3),
    "advance_notice_sent_at" TIMESTAMP(3),
    "hold_checked_at" TIMESTAMP(3),
    "blocked_by_hold_id" UUID,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMP(3),
    "executed_by_id" UUID,
    "executed_at" TIMESTAMP(3),
    "confirmation_evidence_id" UUID,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "deletion_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendors" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "role" "VendorRole" NOT NULL,
    "status" "VendorStatus" NOT NULL DEFAULT 'PROPOSED',
    "services" TEXT,
    "country_code" TEXT,
    "processing_country_codes" TEXT[],
    "contact_email" TEXT,
    "owner_user_id" UUID,
    "due_diligence_status" "DueDiligenceStatus" NOT NULL DEFAULT 'NOT_STARTED',
    "last_reviewed_at" TIMESTAMP(3),
    "next_review_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vendors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_contracts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "vendor_id" UUID NOT NULL,
    "contract_type" "ContractType" NOT NULL,
    "title" TEXT NOT NULL,
    "evidence_id" UUID,
    "signed_at" TIMESTAMP(3),
    "effective_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3),
    "has_security_safeguards_clause" BOOLEAN,
    "has_breach_notification_clause" BOOLEAN,
    "has_deletion_return_clause" BOOLEAN,
    "has_subprocessing_clause" BOOLEAN,
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vendor_contracts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_assessments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "vendor_id" UUID NOT NULL,
    "questionnaire" JSONB NOT NULL DEFAULT '{}',
    "result" "DueDiligenceStatus" NOT NULL,
    "risk_rating" "Severity",
    "notes" TEXT,
    "assessed_by_id" UUID NOT NULL,
    "assessed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "next_review_at" TIMESTAMP(3),

    CONSTRAINT "vendor_assessments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "risks" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "category" TEXT,
    "likelihood" INTEGER NOT NULL,
    "impact" INTEGER NOT NULL,
    "inherent_score" INTEGER NOT NULL,
    "treatment" "RiskTreatment",
    "treatment_plan" TEXT,
    "residual_likelihood" INTEGER,
    "residual_impact" INTEGER,
    "residual_score" INTEGER,
    "status" "RiskStatus" NOT NULL DEFAULT 'IDENTIFIED',
    "owner_user_id" UUID,
    "processing_activity_id" UUID,
    "data_asset_id" UUID,
    "vendor_id" UUID,
    "dpia_id" UUID,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMP(3),
    "due_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "risks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dpias" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "processing_activity_id" UUID,
    "status" "DpiaStatus" NOT NULL DEFAULT 'SCHEDULED',
    "is_sdf_periodic" BOOLEAN NOT NULL DEFAULT false,
    "scheduled_for" TIMESTAMP(3),
    "conducted_at" TIMESTAMP(3),
    "assessor_name" TEXT,
    "is_independent_assessor" BOOLEAN NOT NULL DEFAULT false,
    "summary" TEXT,
    "outcome" TEXT,
    "report_evidence_id" UUID,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMP(3),
    "next_due_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dpias_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "incidents" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "reference" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" "IncidentStatus" NOT NULL DEFAULT 'REPORTED',
    "severity" "Severity" NOT NULL,
    "occurred_at" TIMESTAMP(3),
    "detected_at" TIMESTAMP(3) NOT NULL,
    "aware_at" TIMESTAMP(3) NOT NULL,
    "contained_at" TIMESTAMP(3),
    "closed_at" TIMESTAMP(3),
    "is_personal_data_breach" BOOLEAN,
    "affected_principals_estimate" INTEGER,
    "affected_principal_categories" TEXT[],
    "detailed_report_due_at" TIMESTAMP(3) NOT NULL,
    "board_extension_until" TIMESTAMP(3),
    "board_extension_reference" TEXT,
    "cert_in_applicable" BOOLEAN,
    "cert_in_assessment_notes" TEXT,
    "root_cause" TEXT,
    "remediation" TEXT,
    "lead_user_id" UUID,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "incidents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "incident_data_elements" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "incident_id" UUID NOT NULL,
    "data_element_id" UUID NOT NULL,

    CONSTRAINT "incident_data_elements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "incident_notifications" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "incident_id" UUID NOT NULL,
    "audience" "NotificationAudience" NOT NULL,
    "kind" "IncidentNotificationKind" NOT NULL,
    "status" "IncidentNotificationStatus" NOT NULL DEFAULT 'DRAFT',
    "channel" TEXT,
    "recipient_description" TEXT,
    "content_draft" TEXT,
    "due_at" TIMESTAMP(3),
    "approved_by_id" UUID,
    "approved_at" TIMESTAMP(3),
    "sent_by_id" UUID,
    "sent_at" TIMESTAMP(3),
    "delivery_reference" TEXT,
    "delivery_evidence_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "incident_notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "incident_actions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "incident_id" UUID NOT NULL,
    "action_type" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "actor_id" UUID NOT NULL,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "evidence_id" UUID,

    CONSTRAINT "incident_actions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "regulatory_frameworks" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "regulatory_frameworks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "catalogue_versions" (
    "id" UUID NOT NULL,
    "framework_id" UUID NOT NULL,
    "version" TEXT NOT NULL,
    "status" "CatalogueStatus" NOT NULL DEFAULT 'DRAFT',
    "legal_source_note" TEXT NOT NULL,
    "effective_at" TIMESTAMP(3),
    "approved_by_id" UUID,
    "approved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "catalogue_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "requirements" (
    "id" UUID NOT NULL,
    "catalogue_version_id" UUID NOT NULL,
    "reference" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "source_citation" TEXT NOT NULL,
    "effective_at" TIMESTAMP(3),
    "condition_keys" TEXT[],
    "is_mandatory" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "requirements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "control_definitions" (
    "id" UUID NOT NULL,
    "catalogue_version_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "evidence_criteria" JSONB NOT NULL,
    "condition_keys" TEXT[],
    "is_mandatory" BOOLEAN NOT NULL DEFAULT true,
    "review_interval_days" INTEGER,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "control_definitions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "control_definition_requirements" (
    "id" UUID NOT NULL,
    "control_definition_id" UUID NOT NULL,
    "requirement_id" UUID NOT NULL,

    CONSTRAINT "control_definition_requirements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "applicability_questions" (
    "id" UUID NOT NULL,
    "catalogue_version_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "help_text" TEXT,
    "answer_type" "AnswerType" NOT NULL,
    "options" JSONB,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "applicability_questions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "templates" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "description" TEXT,
    "control_codes" TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "template_versions" (
    "id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "TemplateStatus" NOT NULL DEFAULT 'DRAFT',
    "content" JSONB NOT NULL,
    "content_hash" TEXT NOT NULL,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "template_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assessments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "catalogue_version_id" UUID NOT NULL,
    "type" "AssessmentType" NOT NULL,
    "status" "AssessmentStatus" NOT NULL DEFAULT 'DRAFT',
    "title" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "started_by_id" UUID NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submitted_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "assessments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "applicability_answers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "assessment_id" UUID NOT NULL,
    "question_id" UUID NOT NULL,
    "answer" JSONB NOT NULL,
    "rationale" TEXT,
    "answered_by_id" UUID NOT NULL,
    "answered_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMP(3),

    CONSTRAINT "applicability_answers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "controls" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "assessment_id" UUID NOT NULL,
    "control_definition_id" UUID NOT NULL,
    "applicability" "ControlApplicability" NOT NULL DEFAULT 'UNDETERMINED',
    "status" "ControlStatus" NOT NULL DEFAULT 'UNKNOWN',
    "owner_user_id" UUID,
    "gap_description" TEXT,
    "na_rationale" TEXT,
    "na_approved_by_id" UUID,
    "na_approved_at" TIMESTAMP(3),
    "due_at" TIMESTAMP(3),
    "verified_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3),
    "last_reviewed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "controls_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "control_status_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "control_id" UUID NOT NULL,
    "from_status" "ControlStatus",
    "to_status" "ControlStatus" NOT NULL,
    "from_applicability" "ControlApplicability",
    "to_applicability" "ControlApplicability" NOT NULL,
    "actor_type" "ActorType" NOT NULL,
    "actor_id" UUID,
    "note" TEXT,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "control_status_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "readiness_results" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "assessment_id" UUID NOT NULL,
    "catalogue_version_id" UUID NOT NULL,
    "applicable_count" INTEGER NOT NULL,
    "verified_count" INTEGER NOT NULL,
    "undetermined_count" INTEGER NOT NULL,
    "open_mandatory_count" INTEGER NOT NULL,
    "excluded_na_count" INTEGER NOT NULL,
    "score_percent" DECIMAL(5,2) NOT NULL,
    "ready_for_final_assessment" BOOLEAN NOT NULL,
    "limitations" TEXT NOT NULL,
    "details" JSONB NOT NULL,
    "computed_by_id" UUID,
    "computed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "readiness_results_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tasks" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" "TaskStatus" NOT NULL DEFAULT 'OPEN',
    "priority" "Priority" NOT NULL DEFAULT 'MEDIUM',
    "assignee_user_id" UUID,
    "due_at" TIMESTAMP(3),
    "source_type" TEXT,
    "source_id" UUID,
    "control_id" UUID,
    "created_by_id" UUID,
    "completed_by_id" UUID,
    "completed_at" TIMESTAMP(3),
    "reopen_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "documents" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "document_type" TEXT NOT NULL,
    "template_id" UUID,
    "status" "DocumentStatus" NOT NULL DEFAULT 'DRAFT',
    "owner_user_id" UUID,
    "current_version_no" INTEGER NOT NULL DEFAULT 0,
    "review_due_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document_versions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "content" JSONB,
    "file_object_id" UUID,
    "content_hash" TEXT NOT NULL,
    "change_note" TEXT,
    "effective_at" TIMESTAMP(3),
    "created_by_id" UUID NOT NULL,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document_controls" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "control_id" UUID NOT NULL,

    CONSTRAINT "document_controls_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "file_objects" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "purpose" "FilePurpose" NOT NULL,
    "bucket" TEXT NOT NULL,
    "object_key" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "scan_status" "FileScanStatus" NOT NULL DEFAULT 'PENDING',
    "scanned_at" TIMESTAMP(3),
    "uploaded_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "file_objects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evidence" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "evidence_type" "EvidenceType" NOT NULL,
    "file_object_id" UUID,
    "url" TEXT,
    "source" TEXT NOT NULL,
    "collected_at" TIMESTAMP(3) NOT NULL,
    "scope_description" TEXT,
    "sha256" TEXT NOT NULL,
    "status" "EvidenceStatus" NOT NULL DEFAULT 'SUBMITTED',
    "submitted_by_id" UUID NOT NULL,
    "submitted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3),
    "superseded_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "evidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evidence_links" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "evidence_id" UUID NOT NULL,
    "control_id" UUID,
    "task_id" UUID,
    "finding_id" UUID,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "evidence_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evidence_reviews" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "evidence_id" UUID NOT NULL,
    "reviewer_user_id" UUID NOT NULL,
    "decision" "ReviewDecision" NOT NULL,
    "rationale" TEXT NOT NULL,
    "valid_until" TIMESTAMP(3),
    "reviewed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "evidence_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audits" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "audit_type" "AuditType" NOT NULL,
    "status" "AuditStatus" NOT NULL DEFAULT 'PLANNED',
    "scope_description" TEXT,
    "starts_at" TIMESTAMP(3),
    "ends_at" TIMESTAMP(3),
    "lead_auditor_name" TEXT,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "audits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "findings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "audit_id" UUID,
    "assessment_id" UUID,
    "control_id" UUID,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "severity" "Severity" NOT NULL,
    "status" "FindingStatus" NOT NULL DEFAULT 'OPEN',
    "remediation_plan" TEXT,
    "owner_user_id" UUID,
    "due_at" TIMESTAMP(3),
    "retested_at" TIMESTAMP(3),
    "retest_result" TEXT,
    "closed_by_id" UUID,
    "closed_at" TIMESTAMP(3),
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "findings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "seq" BIGINT NOT NULL DEFAULT 0,
    "actor_type" "ActorType" NOT NULL,
    "actor_id" UUID,
    "action" TEXT NOT NULL,
    "target_type" TEXT,
    "target_id" UUID,
    "request_id" TEXT,
    "ip_hash" TEXT,
    "user_agent_hash" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "prev_hash" TEXT NOT NULL DEFAULT '',
    "hash" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ledger_checkpoints" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "ledger" "LedgerType" NOT NULL,
    "covered_until" TIMESTAMP(3) NOT NULL,
    "entry_count" BIGINT NOT NULL,
    "root_hash" TEXT NOT NULL,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ledger_checkpoints_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_snapshots" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "report_type" "ReportType" NOT NULL,
    "format" "ReportFormat" NOT NULL,
    "status" "JobStatus" NOT NULL DEFAULT 'QUEUED',
    "parameters" JSONB NOT NULL DEFAULT '{}',
    "assessment_id" UUID,
    "file_object_id" UUID,
    "job_run_id" UUID,
    "sha256" TEXT,
    "limitations" TEXT,
    "requested_by_id" UUID NOT NULL,
    "generated_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "report_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integrations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "provider" "IntegrationProvider" NOT NULL,
    "name" TEXT NOT NULL,
    "status" "IntegrationStatus" NOT NULL DEFAULT 'DRAFT',
    "config" JSONB NOT NULL DEFAULT '{}',
    "granted_scopes" TEXT[],
    "last_sync_at" TIMESTAMP(3),
    "last_error" TEXT,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "integrations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "encrypted_credentials" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "purpose" "CredentialPurpose" NOT NULL,
    "integration_id" UUID,
    "ciphertext" BYTEA NOT NULL,
    "key_version" INTEGER NOT NULL,
    "expires_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "encrypted_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "event_type" TEXT NOT NULL,
    "aggregate_type" TEXT NOT NULL,
    "aggregate_id" UUID NOT NULL,
    "payload" JSONB NOT NULL,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dispatched_at" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_endpoints" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "application_id" UUID,
    "url" TEXT NOT NULL,
    "description" TEXT,
    "event_types" TEXT[],
    "status" "WebhookEndpointStatus" NOT NULL DEFAULT 'ACTIVE',
    "signing_secret_id" UUID NOT NULL,
    "previous_signing_secret_id" UUID,
    "previous_secret_valid_until" TIMESTAMP(3),
    "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "webhook_endpoints_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_deliveries" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "endpoint_id" UUID NOT NULL,
    "outbox_event_id" UUID NOT NULL,
    "attempt" INTEGER NOT NULL,
    "status" "WebhookDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "response_status" INTEGER,
    "response_excerpt" TEXT,
    "error" TEXT,
    "duration_ms" INTEGER,
    "next_attempt_at" TIMESTAMP(3),
    "delivered_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_runs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "queue" TEXT NOT NULL,
    "job_name" TEXT NOT NULL,
    "job_id" TEXT NOT NULL,
    "status" "JobStatus" NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "payload_summary" JSONB NOT NULL DEFAULT '{}',
    "result" JSONB,
    "error" TEXT,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "job_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "channel" "NotificationChannel" NOT NULL,
    "recipient_user_id" UUID,
    "recipient_address_enc" BYTEA,
    "recipient_address_hash" TEXT,
    "template_key" TEXT NOT NULL,
    "subject_line" TEXT NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "status" "NotificationStatus" NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "dedupe_key" TEXT,
    "related_type" TEXT,
    "related_id" UUID,
    "scheduled_for" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMP(3),
    "read_at" TIMESTAMP(3),
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_records" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "request_hash" TEXT NOT NULL,
    "response_status" INTEGER NOT NULL,
    "response_body" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "idempotency_records_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_token_key" ON "sessions"("token");

-- CreateIndex
CREATE INDEX "sessions_user_id_idx" ON "sessions"("user_id");

-- CreateIndex
CREATE INDEX "accounts_user_id_idx" ON "accounts"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "accounts_provider_id_account_id_key" ON "accounts"("provider_id", "account_id");

-- CreateIndex
CREATE INDEX "verifications_identifier_idx" ON "verifications"("identifier");

-- CreateIndex
CREATE INDEX "two_factors_user_id_idx" ON "two_factors"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "platform_staff_user_id_key" ON "platform_staff"("user_id");

-- CreateIndex
CREATE INDEX "platform_audit_events_tenant_ref_occurred_at_idx" ON "platform_audit_events"("tenant_ref", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "platform_audit_events_seq_key" ON "platform_audit_events"("seq");

-- CreateIndex
CREATE UNIQUE INDEX "plans_code_key" ON "plans"("code");

-- CreateIndex
CREATE UNIQUE INDEX "plan_entitlements_plan_id_feature_key_key" ON "plan_entitlements"("plan_id", "feature_key");

-- CreateIndex
CREATE UNIQUE INDEX "agreement_documents_type_version_key" ON "agreement_documents"("type", "version");

-- CreateIndex
CREATE UNIQUE INDEX "terms_acceptances_user_id_agreement_document_id_key" ON "terms_acceptances"("user_id", "agreement_document_id");

-- CreateIndex
CREATE UNIQUE INDEX "tenants_slug_key" ON "tenants"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "tenants_provisioning_key_key" ON "tenants"("provisioning_key");

-- CreateIndex
CREATE INDEX "tenants_status_idx" ON "tenants"("status");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_profiles_tenant_id_key" ON "tenant_profiles"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_profiles_tenant_id_id_key" ON "tenant_profiles"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_languages_tenant_id_id_key" ON "tenant_languages"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_languages_tenant_id_locale_key" ON "tenant_languages"("tenant_id", "locale");

-- CreateIndex
CREATE UNIQUE INDEX "departments_tenant_id_id_key" ON "departments"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "departments_tenant_id_name_key" ON "departments"("tenant_id", "name");

-- CreateIndex
CREATE INDEX "memberships_user_id_idx" ON "memberships"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "memberships_tenant_id_id_key" ON "memberships"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "memberships_tenant_id_user_id_key" ON "memberships"("tenant_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "membership_scopes_tenant_id_id_key" ON "membership_scopes"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "membership_scopes_tenant_id_membership_id_scope_type_scope__key" ON "membership_scopes"("tenant_id", "membership_id", "scope_type", "scope_value");

-- CreateIndex
CREATE UNIQUE INDEX "invitations_token_hash_key" ON "invitations"("token_hash");

-- CreateIndex
CREATE INDEX "invitations_tenant_id_email_idx" ON "invitations"("tenant_id", "email");

-- CreateIndex
CREATE UNIQUE INDEX "invitations_tenant_id_id_key" ON "invitations"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_agreements_tenant_id_id_key" ON "tenant_agreements"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_agreements_tenant_id_agreement_document_id_key" ON "tenant_agreements"("tenant_id", "agreement_document_id");

-- CreateIndex
CREATE INDEX "subscriptions_tenant_id_status_idx" ON "subscriptions"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "subscriptions_tenant_id_id_key" ON "subscriptions"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "entitlement_overrides_tenant_id_id_key" ON "entitlement_overrides"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "entitlement_overrides_tenant_id_feature_key_key" ON "entitlement_overrides"("tenant_id", "feature_key");

-- CreateIndex
CREATE UNIQUE INDEX "usage_counters_tenant_id_id_key" ON "usage_counters"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "usage_counters_tenant_id_metric_period_key" ON "usage_counters"("tenant_id", "metric", "period");

-- CreateIndex
CREATE INDEX "support_access_grants_staff_user_id_status_idx" ON "support_access_grants"("staff_user_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "support_access_grants_tenant_id_id_key" ON "support_access_grants"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "applications_site_key_key" ON "applications"("site_key");

-- CreateIndex
CREATE UNIQUE INDEX "applications_tenant_id_id_key" ON "applications"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "application_domains_hostname_idx" ON "application_domains"("hostname");

-- CreateIndex
CREATE UNIQUE INDEX "application_domains_tenant_id_id_key" ON "application_domains"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "application_domains_tenant_id_application_id_hostname_key" ON "application_domains"("tenant_id", "application_id", "hostname");

-- CreateIndex
CREATE UNIQUE INDEX "api_keys_prefix_key" ON "api_keys"("prefix");

-- CreateIndex
CREATE UNIQUE INDEX "api_keys_tenant_id_id_key" ON "api_keys"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "data_elements_tenant_id_id_key" ON "data_elements"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "data_elements_tenant_id_name_key" ON "data_elements"("tenant_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "purposes_tenant_id_id_key" ON "purposes"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "purposes_tenant_id_key_key" ON "purposes"("tenant_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "purpose_versions_tenant_id_id_key" ON "purpose_versions"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "purpose_versions_tenant_id_purpose_id_version_key" ON "purpose_versions"("tenant_id", "purpose_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "purpose_version_data_elements_tenant_id_id_key" ON "purpose_version_data_elements"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "purpose_version_data_elements_tenant_id_purpose_version_id__key" ON "purpose_version_data_elements"("tenant_id", "purpose_version_id", "data_element_id");

-- CreateIndex
CREATE UNIQUE INDEX "notices_tenant_id_id_key" ON "notices"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "notice_versions_tenant_id_id_key" ON "notice_versions"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "notice_versions_tenant_id_notice_id_version_locale_key" ON "notice_versions"("tenant_id", "notice_id", "version", "locale");

-- CreateIndex
CREATE UNIQUE INDEX "notice_version_purposes_tenant_id_id_key" ON "notice_version_purposes"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "notice_version_purposes_tenant_id_notice_version_id_purpose_key" ON "notice_version_purposes"("tenant_id", "notice_version_id", "purpose_version_id");

-- CreateIndex
CREATE UNIQUE INDEX "subjects_tenant_id_id_key" ON "subjects"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "subjects_tenant_id_ref_type_ref_hash_key" ON "subjects"("tenant_id", "ref_type", "ref_hash");

-- CreateIndex
CREATE UNIQUE INDEX "consent_receipts_tenant_id_id_key" ON "consent_receipts"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "consent_receipts_tenant_id_receipt_number_key" ON "consent_receipts"("tenant_id", "receipt_number");

-- CreateIndex
CREATE INDEX "consent_events_tenant_id_subject_id_purpose_id_recorded_at_idx" ON "consent_events"("tenant_id", "subject_id", "purpose_id", "recorded_at");

-- CreateIndex
CREATE UNIQUE INDEX "consent_events_tenant_id_id_key" ON "consent_events"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "consent_events_tenant_id_idempotency_key_key" ON "consent_events"("tenant_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "consent_events_tenant_id_subject_id_seq_key" ON "consent_events"("tenant_id", "subject_id", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "consent_states_tenant_id_id_key" ON "consent_states"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "consent_states_tenant_id_subject_id_purpose_id_key" ON "consent_states"("tenant_id", "subject_id", "purpose_id");

-- CreateIndex
CREATE UNIQUE INDEX "consent_import_batches_tenant_id_id_key" ON "consent_import_batches"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "processing_decisions_tenant_id_decided_at_idx" ON "processing_decisions"("tenant_id", "decided_at");

-- CreateIndex
CREATE UNIQUE INDEX "processing_decisions_tenant_id_id_key" ON "processing_decisions"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "cookie_categories_tenant_id_id_key" ON "cookie_categories"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "cookie_categories_tenant_id_application_id_key_key" ON "cookie_categories"("tenant_id", "application_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "trackers_tenant_id_id_key" ON "trackers"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "scan_runs_tenant_id_id_key" ON "scan_runs"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "scan_findings_tenant_id_id_key" ON "scan_findings"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "guardian_verifications_tenant_id_id_key" ON "guardian_verifications"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "privacy_centres_tenant_id_key" ON "privacy_centres"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "privacy_centres_slug_key" ON "privacy_centres"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "privacy_centres_tenant_id_id_key" ON "privacy_centres"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "privacy_requests_tenant_id_status_due_at_idx" ON "privacy_requests"("tenant_id", "status", "due_at");

-- CreateIndex
CREATE INDEX "privacy_requests_tenant_id_requester_email_hash_idx" ON "privacy_requests"("tenant_id", "requester_email_hash");

-- CreateIndex
CREATE UNIQUE INDEX "privacy_requests_tenant_id_id_key" ON "privacy_requests"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "privacy_requests_tenant_id_reference_key" ON "privacy_requests"("tenant_id", "reference");

-- CreateIndex
CREATE INDEX "privacy_request_events_tenant_id_request_id_occurred_at_idx" ON "privacy_request_events"("tenant_id", "request_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "privacy_request_events_tenant_id_id_key" ON "privacy_request_events"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "privacy_request_actions_tenant_id_id_key" ON "privacy_request_actions"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "identity_verifications_tenant_id_id_key" ON "identity_verifications"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "communications_tenant_id_id_key" ON "communications"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "nominations_tenant_id_id_key" ON "nominations"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "grievances_tenant_id_status_due_at_idx" ON "grievances"("tenant_id", "status", "due_at");

-- CreateIndex
CREATE UNIQUE INDEX "grievances_tenant_id_id_key" ON "grievances"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "grievances_tenant_id_reference_key" ON "grievances"("tenant_id", "reference");

-- CreateIndex
CREATE INDEX "grievance_events_tenant_id_grievance_id_occurred_at_idx" ON "grievance_events"("tenant_id", "grievance_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "grievance_events_tenant_id_id_key" ON "grievance_events"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "classifications_tenant_id_id_key" ON "classifications"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "classifications_tenant_id_name_key" ON "classifications"("tenant_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "data_assets_tenant_id_id_key" ON "data_assets"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "data_assets_tenant_id_name_key" ON "data_assets"("tenant_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "data_asset_elements_tenant_id_id_key" ON "data_asset_elements"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "data_asset_elements_tenant_id_data_asset_id_data_element_id_key" ON "data_asset_elements"("tenant_id", "data_asset_id", "data_element_id");

-- CreateIndex
CREATE UNIQUE INDEX "processing_activities_tenant_id_id_key" ON "processing_activities"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "processing_activities_tenant_id_name_key" ON "processing_activities"("tenant_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "processing_activity_elements_tenant_id_id_key" ON "processing_activity_elements"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "processing_activity_elements_tenant_id_processing_activity__key" ON "processing_activity_elements"("tenant_id", "processing_activity_id", "data_element_id");

-- CreateIndex
CREATE UNIQUE INDEX "processing_activity_assets_tenant_id_id_key" ON "processing_activity_assets"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "processing_activity_assets_tenant_id_processing_activity_id_key" ON "processing_activity_assets"("tenant_id", "processing_activity_id", "data_asset_id");

-- CreateIndex
CREATE UNIQUE INDEX "processing_activity_recipients_tenant_id_id_key" ON "processing_activity_recipients"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "processing_activity_recipients_tenant_id_processing_activit_key" ON "processing_activity_recipients"("tenant_id", "processing_activity_id", "recipient_id");

-- CreateIndex
CREATE UNIQUE INDEX "recipients_tenant_id_id_key" ON "recipients"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "recipients_tenant_id_name_key" ON "recipients"("tenant_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "data_flows_tenant_id_id_key" ON "data_flows"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "retention_rules_tenant_id_id_key" ON "retention_rules"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "retention_rules_tenant_id_name_key" ON "retention_rules"("tenant_id", "name");

-- CreateIndex
CREATE INDEX "legal_holds_tenant_id_status_idx" ON "legal_holds"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "legal_holds_tenant_id_id_key" ON "legal_holds"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "deletion_tasks_tenant_id_status_due_at_idx" ON "deletion_tasks"("tenant_id", "status", "due_at");

-- CreateIndex
CREATE UNIQUE INDEX "deletion_tasks_tenant_id_id_key" ON "deletion_tasks"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "vendors_tenant_id_id_key" ON "vendors"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "vendors_tenant_id_name_key" ON "vendors"("tenant_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_contracts_tenant_id_id_key" ON "vendor_contracts"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_assessments_tenant_id_id_key" ON "vendor_assessments"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "risks_tenant_id_id_key" ON "risks"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "dpias_tenant_id_id_key" ON "dpias"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "incidents_tenant_id_status_idx" ON "incidents"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "incidents_tenant_id_id_key" ON "incidents"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "incidents_tenant_id_reference_key" ON "incidents"("tenant_id", "reference");

-- CreateIndex
CREATE UNIQUE INDEX "incident_data_elements_tenant_id_id_key" ON "incident_data_elements"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "incident_data_elements_tenant_id_incident_id_data_element_i_key" ON "incident_data_elements"("tenant_id", "incident_id", "data_element_id");

-- CreateIndex
CREATE INDEX "incident_notifications_tenant_id_status_due_at_idx" ON "incident_notifications"("tenant_id", "status", "due_at");

-- CreateIndex
CREATE UNIQUE INDEX "incident_notifications_tenant_id_id_key" ON "incident_notifications"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "incident_actions_tenant_id_id_key" ON "incident_actions"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "regulatory_frameworks_code_key" ON "regulatory_frameworks"("code");

-- CreateIndex
CREATE UNIQUE INDEX "catalogue_versions_framework_id_version_key" ON "catalogue_versions"("framework_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "requirements_catalogue_version_id_reference_key" ON "requirements"("catalogue_version_id", "reference");

-- CreateIndex
CREATE UNIQUE INDEX "control_definitions_catalogue_version_id_code_key" ON "control_definitions"("catalogue_version_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "control_definition_requirements_control_definition_id_requi_key" ON "control_definition_requirements"("control_definition_id", "requirement_id");

-- CreateIndex
CREATE UNIQUE INDEX "applicability_questions_catalogue_version_id_key_key" ON "applicability_questions"("catalogue_version_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "templates_code_key" ON "templates"("code");

-- CreateIndex
CREATE UNIQUE INDEX "template_versions_template_id_version_key" ON "template_versions"("template_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "assessments_tenant_id_id_key" ON "assessments"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "assessments_tenant_id_type_version_key" ON "assessments"("tenant_id", "type", "version");

-- CreateIndex
CREATE UNIQUE INDEX "applicability_answers_tenant_id_id_key" ON "applicability_answers"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "applicability_answers_tenant_id_assessment_id_question_id_key" ON "applicability_answers"("tenant_id", "assessment_id", "question_id");

-- CreateIndex
CREATE INDEX "controls_tenant_id_status_idx" ON "controls"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "controls_tenant_id_id_key" ON "controls"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "controls_tenant_id_assessment_id_control_definition_id_key" ON "controls"("tenant_id", "assessment_id", "control_definition_id");

-- CreateIndex
CREATE INDEX "control_status_events_tenant_id_control_id_occurred_at_idx" ON "control_status_events"("tenant_id", "control_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "control_status_events_tenant_id_id_key" ON "control_status_events"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "readiness_results_tenant_id_assessment_id_computed_at_idx" ON "readiness_results"("tenant_id", "assessment_id", "computed_at");

-- CreateIndex
CREATE UNIQUE INDEX "readiness_results_tenant_id_id_key" ON "readiness_results"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "tasks_tenant_id_status_due_at_idx" ON "tasks"("tenant_id", "status", "due_at");

-- CreateIndex
CREATE INDEX "tasks_tenant_id_assignee_user_id_status_idx" ON "tasks"("tenant_id", "assignee_user_id", "status");

-- CreateIndex
CREATE INDEX "tasks_tenant_id_source_type_source_id_idx" ON "tasks"("tenant_id", "source_type", "source_id");

-- CreateIndex
CREATE UNIQUE INDEX "tasks_tenant_id_id_key" ON "tasks"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "documents_tenant_id_id_key" ON "documents"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "document_versions_tenant_id_id_key" ON "document_versions"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "document_versions_tenant_id_document_id_version_key" ON "document_versions"("tenant_id", "document_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "document_controls_tenant_id_id_key" ON "document_controls"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "document_controls_tenant_id_document_id_control_id_key" ON "document_controls"("tenant_id", "document_id", "control_id");

-- CreateIndex
CREATE UNIQUE INDEX "file_objects_object_key_key" ON "file_objects"("object_key");

-- CreateIndex
CREATE UNIQUE INDEX "file_objects_tenant_id_id_key" ON "file_objects"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "evidence_tenant_id_status_expires_at_idx" ON "evidence"("tenant_id", "status", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "evidence_tenant_id_id_key" ON "evidence"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "evidence_links_tenant_id_control_id_idx" ON "evidence_links"("tenant_id", "control_id");

-- CreateIndex
CREATE UNIQUE INDEX "evidence_links_tenant_id_id_key" ON "evidence_links"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "evidence_reviews_tenant_id_evidence_id_reviewed_at_idx" ON "evidence_reviews"("tenant_id", "evidence_id", "reviewed_at");

-- CreateIndex
CREATE UNIQUE INDEX "evidence_reviews_tenant_id_id_key" ON "evidence_reviews"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "audits_tenant_id_id_key" ON "audits"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "findings_tenant_id_status_idx" ON "findings"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "findings_tenant_id_id_key" ON "findings"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "audit_events_tenant_id_occurred_at_idx" ON "audit_events"("tenant_id", "occurred_at");

-- CreateIndex
CREATE INDEX "audit_events_tenant_id_target_type_target_id_idx" ON "audit_events"("tenant_id", "target_type", "target_id");

-- CreateIndex
CREATE UNIQUE INDEX "audit_events_tenant_id_id_key" ON "audit_events"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "audit_events_tenant_id_seq_key" ON "audit_events"("tenant_id", "seq");

-- CreateIndex
CREATE INDEX "ledger_checkpoints_tenant_id_ledger_covered_until_idx" ON "ledger_checkpoints"("tenant_id", "ledger", "covered_until");

-- CreateIndex
CREATE UNIQUE INDEX "ledger_checkpoints_tenant_id_id_key" ON "ledger_checkpoints"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "report_snapshots_tenant_id_id_key" ON "report_snapshots"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "integrations_tenant_id_id_key" ON "integrations"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "encrypted_credentials_tenant_id_id_key" ON "encrypted_credentials"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "outbox_events_dispatched_at_occurred_at_idx" ON "outbox_events"("dispatched_at", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_events_tenant_id_id_key" ON "outbox_events"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_endpoints_tenant_id_id_key" ON "webhook_endpoints"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "webhook_deliveries_status_next_attempt_at_idx" ON "webhook_deliveries"("status", "next_attempt_at");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_deliveries_tenant_id_id_key" ON "webhook_deliveries"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_deliveries_tenant_id_endpoint_id_outbox_event_id_at_key" ON "webhook_deliveries"("tenant_id", "endpoint_id", "outbox_event_id", "attempt");

-- CreateIndex
CREATE INDEX "job_runs_tenant_id_status_created_at_idx" ON "job_runs"("tenant_id", "status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "job_runs_tenant_id_id_key" ON "job_runs"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "job_runs_tenant_id_queue_job_id_key" ON "job_runs"("tenant_id", "queue", "job_id");

-- CreateIndex
CREATE INDEX "notifications_status_scheduled_for_idx" ON "notifications"("status", "scheduled_for");

-- CreateIndex
CREATE INDEX "notifications_tenant_id_recipient_user_id_read_at_idx" ON "notifications"("tenant_id", "recipient_user_id", "read_at");

-- CreateIndex
CREATE UNIQUE INDEX "notifications_tenant_id_id_key" ON "notifications"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "notifications_tenant_id_dedupe_key_key" ON "notifications"("tenant_id", "dedupe_key");

-- CreateIndex
CREATE INDEX "idempotency_records_expires_at_idx" ON "idempotency_records"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_records_tenant_id_id_key" ON "idempotency_records"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_records_tenant_id_scope_key_key" ON "idempotency_records"("tenant_id", "scope", "key");

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "two_factors" ADD CONSTRAINT "two_factors_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_staff" ADD CONSTRAINT "platform_staff_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plan_entitlements" ADD CONSTRAINT "plan_entitlements_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "terms_acceptances" ADD CONSTRAINT "terms_acceptances_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "terms_acceptances" ADD CONSTRAINT "terms_acceptances_agreement_document_id_fkey" FOREIGN KEY ("agreement_document_id") REFERENCES "agreement_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_profiles" ADD CONSTRAINT "tenant_profiles_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_languages" ADD CONSTRAINT "tenant_languages_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "departments" ADD CONSTRAINT "departments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "departments" ADD CONSTRAINT "departments_tenant_id_owner_user_id_fkey" FOREIGN KEY ("tenant_id", "owner_user_id") REFERENCES "memberships"("tenant_id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "membership_scopes" ADD CONSTRAINT "membership_scopes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "membership_scopes" ADD CONSTRAINT "membership_scopes_tenant_id_membership_id_fkey" FOREIGN KEY ("tenant_id", "membership_id") REFERENCES "memberships"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_agreements" ADD CONSTRAINT "tenant_agreements_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_agreements" ADD CONSTRAINT "tenant_agreements_agreement_document_id_fkey" FOREIGN KEY ("agreement_document_id") REFERENCES "agreement_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entitlement_overrides" ADD CONSTRAINT "entitlement_overrides_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "usage_counters" ADD CONSTRAINT "usage_counters_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_access_grants" ADD CONSTRAINT "support_access_grants_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "applications" ADD CONSTRAINT "applications_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_domains" ADD CONSTRAINT "application_domains_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_domains" ADD CONSTRAINT "application_domains_tenant_id_application_id_fkey" FOREIGN KEY ("tenant_id", "application_id") REFERENCES "applications"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_tenant_id_application_id_fkey" FOREIGN KEY ("tenant_id", "application_id") REFERENCES "applications"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_elements" ADD CONSTRAINT "data_elements_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_elements" ADD CONSTRAINT "data_elements_tenant_id_classification_id_fkey" FOREIGN KEY ("tenant_id", "classification_id") REFERENCES "classifications"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purposes" ADD CONSTRAINT "purposes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purposes" ADD CONSTRAINT "purposes_tenant_id_owner_user_id_fkey" FOREIGN KEY ("tenant_id", "owner_user_id") REFERENCES "memberships"("tenant_id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purpose_versions" ADD CONSTRAINT "purpose_versions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purpose_versions" ADD CONSTRAINT "purpose_versions_tenant_id_purpose_id_fkey" FOREIGN KEY ("tenant_id", "purpose_id") REFERENCES "purposes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purpose_version_data_elements" ADD CONSTRAINT "purpose_version_data_elements_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purpose_version_data_elements" ADD CONSTRAINT "purpose_version_data_elements_tenant_id_purpose_version_id_fkey" FOREIGN KEY ("tenant_id", "purpose_version_id") REFERENCES "purpose_versions"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purpose_version_data_elements" ADD CONSTRAINT "purpose_version_data_elements_tenant_id_data_element_id_fkey" FOREIGN KEY ("tenant_id", "data_element_id") REFERENCES "data_elements"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notices" ADD CONSTRAINT "notices_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notices" ADD CONSTRAINT "notices_tenant_id_application_id_fkey" FOREIGN KEY ("tenant_id", "application_id") REFERENCES "applications"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notice_versions" ADD CONSTRAINT "notice_versions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notice_versions" ADD CONSTRAINT "notice_versions_tenant_id_notice_id_fkey" FOREIGN KEY ("tenant_id", "notice_id") REFERENCES "notices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notice_version_purposes" ADD CONSTRAINT "notice_version_purposes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notice_version_purposes" ADD CONSTRAINT "notice_version_purposes_tenant_id_notice_version_id_fkey" FOREIGN KEY ("tenant_id", "notice_version_id") REFERENCES "notice_versions"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notice_version_purposes" ADD CONSTRAINT "notice_version_purposes_tenant_id_purpose_version_id_fkey" FOREIGN KEY ("tenant_id", "purpose_version_id") REFERENCES "purpose_versions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subjects" ADD CONSTRAINT "subjects_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_receipts" ADD CONSTRAINT "consent_receipts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_receipts" ADD CONSTRAINT "consent_receipts_tenant_id_subject_id_fkey" FOREIGN KEY ("tenant_id", "subject_id") REFERENCES "subjects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_receipts" ADD CONSTRAINT "consent_receipts_tenant_id_application_id_fkey" FOREIGN KEY ("tenant_id", "application_id") REFERENCES "applications"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_receipts" ADD CONSTRAINT "consent_receipts_tenant_id_notice_version_id_fkey" FOREIGN KEY ("tenant_id", "notice_version_id") REFERENCES "notice_versions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_events" ADD CONSTRAINT "consent_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_events" ADD CONSTRAINT "consent_events_tenant_id_subject_id_fkey" FOREIGN KEY ("tenant_id", "subject_id") REFERENCES "subjects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_events" ADD CONSTRAINT "consent_events_tenant_id_purpose_id_fkey" FOREIGN KEY ("tenant_id", "purpose_id") REFERENCES "purposes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_events" ADD CONSTRAINT "consent_events_tenant_id_purpose_version_id_fkey" FOREIGN KEY ("tenant_id", "purpose_version_id") REFERENCES "purpose_versions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_events" ADD CONSTRAINT "consent_events_tenant_id_notice_version_id_fkey" FOREIGN KEY ("tenant_id", "notice_version_id") REFERENCES "notice_versions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_events" ADD CONSTRAINT "consent_events_tenant_id_application_id_fkey" FOREIGN KEY ("tenant_id", "application_id") REFERENCES "applications"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_events" ADD CONSTRAINT "consent_events_tenant_id_receipt_id_fkey" FOREIGN KEY ("tenant_id", "receipt_id") REFERENCES "consent_receipts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_events" ADD CONSTRAINT "consent_events_tenant_id_import_batch_id_fkey" FOREIGN KEY ("tenant_id", "import_batch_id") REFERENCES "consent_import_batches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_states" ADD CONSTRAINT "consent_states_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_states" ADD CONSTRAINT "consent_states_tenant_id_subject_id_fkey" FOREIGN KEY ("tenant_id", "subject_id") REFERENCES "subjects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_states" ADD CONSTRAINT "consent_states_tenant_id_purpose_id_fkey" FOREIGN KEY ("tenant_id", "purpose_id") REFERENCES "purposes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_states" ADD CONSTRAINT "consent_states_tenant_id_last_event_id_fkey" FOREIGN KEY ("tenant_id", "last_event_id") REFERENCES "consent_events"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_import_batches" ADD CONSTRAINT "consent_import_batches_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_import_batches" ADD CONSTRAINT "consent_import_batches_tenant_id_application_id_fkey" FOREIGN KEY ("tenant_id", "application_id") REFERENCES "applications"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_import_batches" ADD CONSTRAINT "consent_import_batches_tenant_id_source_file_id_fkey" FOREIGN KEY ("tenant_id", "source_file_id") REFERENCES "file_objects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "processing_decisions" ADD CONSTRAINT "processing_decisions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "processing_decisions" ADD CONSTRAINT "processing_decisions_tenant_id_application_id_fkey" FOREIGN KEY ("tenant_id", "application_id") REFERENCES "applications"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "processing_decisions" ADD CONSTRAINT "processing_decisions_tenant_id_api_key_id_fkey" FOREIGN KEY ("tenant_id", "api_key_id") REFERENCES "api_keys"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "processing_decisions" ADD CONSTRAINT "processing_decisions_tenant_id_subject_id_fkey" FOREIGN KEY ("tenant_id", "subject_id") REFERENCES "subjects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "processing_decisions" ADD CONSTRAINT "processing_decisions_tenant_id_purpose_id_fkey" FOREIGN KEY ("tenant_id", "purpose_id") REFERENCES "purposes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "processing_decisions" ADD CONSTRAINT "processing_decisions_tenant_id_consent_event_id_fkey" FOREIGN KEY ("tenant_id", "consent_event_id") REFERENCES "consent_events"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cookie_categories" ADD CONSTRAINT "cookie_categories_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cookie_categories" ADD CONSTRAINT "cookie_categories_tenant_id_application_id_fkey" FOREIGN KEY ("tenant_id", "application_id") REFERENCES "applications"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cookie_categories" ADD CONSTRAINT "cookie_categories_tenant_id_purpose_id_fkey" FOREIGN KEY ("tenant_id", "purpose_id") REFERENCES "purposes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trackers" ADD CONSTRAINT "trackers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trackers" ADD CONSTRAINT "trackers_tenant_id_application_id_fkey" FOREIGN KEY ("tenant_id", "application_id") REFERENCES "applications"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trackers" ADD CONSTRAINT "trackers_tenant_id_category_id_fkey" FOREIGN KEY ("tenant_id", "category_id") REFERENCES "cookie_categories"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scan_runs" ADD CONSTRAINT "scan_runs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scan_runs" ADD CONSTRAINT "scan_runs_tenant_id_application_id_fkey" FOREIGN KEY ("tenant_id", "application_id") REFERENCES "applications"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scan_findings" ADD CONSTRAINT "scan_findings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scan_findings" ADD CONSTRAINT "scan_findings_tenant_id_scan_run_id_fkey" FOREIGN KEY ("tenant_id", "scan_run_id") REFERENCES "scan_runs"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scan_findings" ADD CONSTRAINT "scan_findings_tenant_id_mapped_tracker_id_fkey" FOREIGN KEY ("tenant_id", "mapped_tracker_id") REFERENCES "trackers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guardian_verifications" ADD CONSTRAINT "guardian_verifications_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guardian_verifications" ADD CONSTRAINT "guardian_verifications_tenant_id_principal_subject_id_fkey" FOREIGN KEY ("tenant_id", "principal_subject_id") REFERENCES "subjects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guardian_verifications" ADD CONSTRAINT "guardian_verifications_tenant_id_guardian_subject_id_fkey" FOREIGN KEY ("tenant_id", "guardian_subject_id") REFERENCES "subjects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guardian_verifications" ADD CONSTRAINT "guardian_verifications_tenant_id_evidence_id_fkey" FOREIGN KEY ("tenant_id", "evidence_id") REFERENCES "evidence"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "privacy_centres" ADD CONSTRAINT "privacy_centres_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "privacy_requests" ADD CONSTRAINT "privacy_requests_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "privacy_requests" ADD CONSTRAINT "privacy_requests_tenant_id_subject_id_fkey" FOREIGN KEY ("tenant_id", "subject_id") REFERENCES "subjects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "privacy_requests" ADD CONSTRAINT "privacy_requests_tenant_id_nomination_id_fkey" FOREIGN KEY ("tenant_id", "nomination_id") REFERENCES "nominations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "privacy_requests" ADD CONSTRAINT "privacy_requests_tenant_id_assignee_user_id_fkey" FOREIGN KEY ("tenant_id", "assignee_user_id") REFERENCES "memberships"("tenant_id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "privacy_request_events" ADD CONSTRAINT "privacy_request_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "privacy_request_events" ADD CONSTRAINT "privacy_request_events_tenant_id_request_id_fkey" FOREIGN KEY ("tenant_id", "request_id") REFERENCES "privacy_requests"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "privacy_request_actions" ADD CONSTRAINT "privacy_request_actions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "privacy_request_actions" ADD CONSTRAINT "privacy_request_actions_tenant_id_request_id_fkey" FOREIGN KEY ("tenant_id", "request_id") REFERENCES "privacy_requests"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "privacy_request_actions" ADD CONSTRAINT "privacy_request_actions_tenant_id_evidence_id_fkey" FOREIGN KEY ("tenant_id", "evidence_id") REFERENCES "evidence"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity_verifications" ADD CONSTRAINT "identity_verifications_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity_verifications" ADD CONSTRAINT "identity_verifications_tenant_id_request_id_fkey" FOREIGN KEY ("tenant_id", "request_id") REFERENCES "privacy_requests"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "communications" ADD CONSTRAINT "communications_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "communications" ADD CONSTRAINT "communications_tenant_id_privacy_request_id_fkey" FOREIGN KEY ("tenant_id", "privacy_request_id") REFERENCES "privacy_requests"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "communications" ADD CONSTRAINT "communications_tenant_id_grievance_id_fkey" FOREIGN KEY ("tenant_id", "grievance_id") REFERENCES "grievances"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "communications" ADD CONSTRAINT "communications_tenant_id_file_object_id_fkey" FOREIGN KEY ("tenant_id", "file_object_id") REFERENCES "file_objects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "communications" ADD CONSTRAINT "communications_tenant_id_notification_id_fkey" FOREIGN KEY ("tenant_id", "notification_id") REFERENCES "notifications"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "nominations" ADD CONSTRAINT "nominations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "nominations" ADD CONSTRAINT "nominations_tenant_id_subject_id_fkey" FOREIGN KEY ("tenant_id", "subject_id") REFERENCES "subjects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "nominations" ADD CONSTRAINT "nominations_tenant_id_created_via_request_id_fkey" FOREIGN KEY ("tenant_id", "created_via_request_id") REFERENCES "privacy_requests"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievances" ADD CONSTRAINT "grievances_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievances" ADD CONSTRAINT "grievances_tenant_id_subject_id_fkey" FOREIGN KEY ("tenant_id", "subject_id") REFERENCES "subjects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievances" ADD CONSTRAINT "grievances_tenant_id_privacy_request_id_fkey" FOREIGN KEY ("tenant_id", "privacy_request_id") REFERENCES "privacy_requests"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievances" ADD CONSTRAINT "grievances_tenant_id_assignee_user_id_fkey" FOREIGN KEY ("tenant_id", "assignee_user_id") REFERENCES "memberships"("tenant_id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievance_events" ADD CONSTRAINT "grievance_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievance_events" ADD CONSTRAINT "grievance_events_tenant_id_grievance_id_fkey" FOREIGN KEY ("tenant_id", "grievance_id") REFERENCES "grievances"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "classifications" ADD CONSTRAINT "classifications_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_assets" ADD CONSTRAINT "data_assets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_assets" ADD CONSTRAINT "data_assets_tenant_id_department_id_fkey" FOREIGN KEY ("tenant_id", "department_id") REFERENCES "departments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_assets" ADD CONSTRAINT "data_assets_tenant_id_owner_user_id_fkey" FOREIGN KEY ("tenant_id", "owner_user_id") REFERENCES "memberships"("tenant_id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_assets" ADD CONSTRAINT "data_assets_tenant_id_classification_id_fkey" FOREIGN KEY ("tenant_id", "classification_id") REFERENCES "classifications"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_assets" ADD CONSTRAINT "data_assets_tenant_id_hosting_vendor_id_fkey" FOREIGN KEY ("tenant_id", "hosting_vendor_id") REFERENCES "vendors"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_asset_elements" ADD CONSTRAINT "data_asset_elements_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_asset_elements" ADD CONSTRAINT "data_asset_elements_tenant_id_data_asset_id_fkey" FOREIGN KEY ("tenant_id", "data_asset_id") REFERENCES "data_assets"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_asset_elements" ADD CONSTRAINT "data_asset_elements_tenant_id_data_element_id_fkey" FOREIGN KEY ("tenant_id", "data_element_id") REFERENCES "data_elements"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "processing_activities" ADD CONSTRAINT "processing_activities_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "processing_activities" ADD CONSTRAINT "processing_activities_tenant_id_purpose_id_fkey" FOREIGN KEY ("tenant_id", "purpose_id") REFERENCES "purposes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "processing_activities" ADD CONSTRAINT "processing_activities_tenant_id_department_id_fkey" FOREIGN KEY ("tenant_id", "department_id") REFERENCES "departments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "processing_activities" ADD CONSTRAINT "processing_activities_tenant_id_owner_user_id_fkey" FOREIGN KEY ("tenant_id", "owner_user_id") REFERENCES "memberships"("tenant_id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "processing_activities" ADD CONSTRAINT "processing_activities_tenant_id_retention_rule_id_fkey" FOREIGN KEY ("tenant_id", "retention_rule_id") REFERENCES "retention_rules"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "processing_activity_elements" ADD CONSTRAINT "processing_activity_elements_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "processing_activity_elements" ADD CONSTRAINT "processing_activity_elements_tenant_id_processing_activity_fkey" FOREIGN KEY ("tenant_id", "processing_activity_id") REFERENCES "processing_activities"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "processing_activity_elements" ADD CONSTRAINT "processing_activity_elements_tenant_id_data_element_id_fkey" FOREIGN KEY ("tenant_id", "data_element_id") REFERENCES "data_elements"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "processing_activity_assets" ADD CONSTRAINT "processing_activity_assets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "processing_activity_assets" ADD CONSTRAINT "processing_activity_assets_tenant_id_processing_activity_i_fkey" FOREIGN KEY ("tenant_id", "processing_activity_id") REFERENCES "processing_activities"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "processing_activity_assets" ADD CONSTRAINT "processing_activity_assets_tenant_id_data_asset_id_fkey" FOREIGN KEY ("tenant_id", "data_asset_id") REFERENCES "data_assets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "processing_activity_recipients" ADD CONSTRAINT "processing_activity_recipients_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "processing_activity_recipients" ADD CONSTRAINT "processing_activity_recipients_tenant_id_processing_activi_fkey" FOREIGN KEY ("tenant_id", "processing_activity_id") REFERENCES "processing_activities"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "processing_activity_recipients" ADD CONSTRAINT "processing_activity_recipients_tenant_id_recipient_id_fkey" FOREIGN KEY ("tenant_id", "recipient_id") REFERENCES "recipients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recipients" ADD CONSTRAINT "recipients_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recipients" ADD CONSTRAINT "recipients_tenant_id_vendor_id_fkey" FOREIGN KEY ("tenant_id", "vendor_id") REFERENCES "vendors"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_flows" ADD CONSTRAINT "data_flows_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_flows" ADD CONSTRAINT "data_flows_tenant_id_source_asset_id_fkey" FOREIGN KEY ("tenant_id", "source_asset_id") REFERENCES "data_assets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_flows" ADD CONSTRAINT "data_flows_tenant_id_destination_asset_id_fkey" FOREIGN KEY ("tenant_id", "destination_asset_id") REFERENCES "data_assets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_flows" ADD CONSTRAINT "data_flows_tenant_id_recipient_id_fkey" FOREIGN KEY ("tenant_id", "recipient_id") REFERENCES "recipients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_flows" ADD CONSTRAINT "data_flows_tenant_id_processing_activity_id_fkey" FOREIGN KEY ("tenant_id", "processing_activity_id") REFERENCES "processing_activities"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "retention_rules" ADD CONSTRAINT "retention_rules_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "legal_holds" ADD CONSTRAINT "legal_holds_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "legal_holds" ADD CONSTRAINT "legal_holds_tenant_id_subject_id_fkey" FOREIGN KEY ("tenant_id", "subject_id") REFERENCES "subjects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "legal_holds" ADD CONSTRAINT "legal_holds_tenant_id_data_asset_id_fkey" FOREIGN KEY ("tenant_id", "data_asset_id") REFERENCES "data_assets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "legal_holds" ADD CONSTRAINT "legal_holds_tenant_id_processing_activity_id_fkey" FOREIGN KEY ("tenant_id", "processing_activity_id") REFERENCES "processing_activities"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deletion_tasks" ADD CONSTRAINT "deletion_tasks_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deletion_tasks" ADD CONSTRAINT "deletion_tasks_tenant_id_retention_rule_id_fkey" FOREIGN KEY ("tenant_id", "retention_rule_id") REFERENCES "retention_rules"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deletion_tasks" ADD CONSTRAINT "deletion_tasks_tenant_id_privacy_request_id_fkey" FOREIGN KEY ("tenant_id", "privacy_request_id") REFERENCES "privacy_requests"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deletion_tasks" ADD CONSTRAINT "deletion_tasks_tenant_id_subject_id_fkey" FOREIGN KEY ("tenant_id", "subject_id") REFERENCES "subjects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deletion_tasks" ADD CONSTRAINT "deletion_tasks_tenant_id_data_asset_id_fkey" FOREIGN KEY ("tenant_id", "data_asset_id") REFERENCES "data_assets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deletion_tasks" ADD CONSTRAINT "deletion_tasks_tenant_id_vendor_id_fkey" FOREIGN KEY ("tenant_id", "vendor_id") REFERENCES "vendors"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deletion_tasks" ADD CONSTRAINT "deletion_tasks_tenant_id_parent_task_id_fkey" FOREIGN KEY ("tenant_id", "parent_task_id") REFERENCES "deletion_tasks"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deletion_tasks" ADD CONSTRAINT "deletion_tasks_tenant_id_blocked_by_hold_id_fkey" FOREIGN KEY ("tenant_id", "blocked_by_hold_id") REFERENCES "legal_holds"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deletion_tasks" ADD CONSTRAINT "deletion_tasks_tenant_id_confirmation_evidence_id_fkey" FOREIGN KEY ("tenant_id", "confirmation_evidence_id") REFERENCES "evidence"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendors" ADD CONSTRAINT "vendors_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendors" ADD CONSTRAINT "vendors_tenant_id_owner_user_id_fkey" FOREIGN KEY ("tenant_id", "owner_user_id") REFERENCES "memberships"("tenant_id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_contracts" ADD CONSTRAINT "vendor_contracts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_contracts" ADD CONSTRAINT "vendor_contracts_tenant_id_vendor_id_fkey" FOREIGN KEY ("tenant_id", "vendor_id") REFERENCES "vendors"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_contracts" ADD CONSTRAINT "vendor_contracts_tenant_id_evidence_id_fkey" FOREIGN KEY ("tenant_id", "evidence_id") REFERENCES "evidence"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_assessments" ADD CONSTRAINT "vendor_assessments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_assessments" ADD CONSTRAINT "vendor_assessments_tenant_id_vendor_id_fkey" FOREIGN KEY ("tenant_id", "vendor_id") REFERENCES "vendors"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "risks" ADD CONSTRAINT "risks_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "risks" ADD CONSTRAINT "risks_tenant_id_owner_user_id_fkey" FOREIGN KEY ("tenant_id", "owner_user_id") REFERENCES "memberships"("tenant_id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "risks" ADD CONSTRAINT "risks_tenant_id_processing_activity_id_fkey" FOREIGN KEY ("tenant_id", "processing_activity_id") REFERENCES "processing_activities"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "risks" ADD CONSTRAINT "risks_tenant_id_data_asset_id_fkey" FOREIGN KEY ("tenant_id", "data_asset_id") REFERENCES "data_assets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "risks" ADD CONSTRAINT "risks_tenant_id_vendor_id_fkey" FOREIGN KEY ("tenant_id", "vendor_id") REFERENCES "vendors"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "risks" ADD CONSTRAINT "risks_tenant_id_dpia_id_fkey" FOREIGN KEY ("tenant_id", "dpia_id") REFERENCES "dpias"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dpias" ADD CONSTRAINT "dpias_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dpias" ADD CONSTRAINT "dpias_tenant_id_processing_activity_id_fkey" FOREIGN KEY ("tenant_id", "processing_activity_id") REFERENCES "processing_activities"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dpias" ADD CONSTRAINT "dpias_tenant_id_report_evidence_id_fkey" FOREIGN KEY ("tenant_id", "report_evidence_id") REFERENCES "evidence"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "incidents" ADD CONSTRAINT "incidents_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "incidents" ADD CONSTRAINT "incidents_tenant_id_lead_user_id_fkey" FOREIGN KEY ("tenant_id", "lead_user_id") REFERENCES "memberships"("tenant_id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "incident_data_elements" ADD CONSTRAINT "incident_data_elements_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "incident_data_elements" ADD CONSTRAINT "incident_data_elements_tenant_id_incident_id_fkey" FOREIGN KEY ("tenant_id", "incident_id") REFERENCES "incidents"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "incident_data_elements" ADD CONSTRAINT "incident_data_elements_tenant_id_data_element_id_fkey" FOREIGN KEY ("tenant_id", "data_element_id") REFERENCES "data_elements"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "incident_notifications" ADD CONSTRAINT "incident_notifications_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "incident_notifications" ADD CONSTRAINT "incident_notifications_tenant_id_incident_id_fkey" FOREIGN KEY ("tenant_id", "incident_id") REFERENCES "incidents"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "incident_notifications" ADD CONSTRAINT "incident_notifications_tenant_id_delivery_evidence_id_fkey" FOREIGN KEY ("tenant_id", "delivery_evidence_id") REFERENCES "evidence"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "incident_actions" ADD CONSTRAINT "incident_actions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "incident_actions" ADD CONSTRAINT "incident_actions_tenant_id_incident_id_fkey" FOREIGN KEY ("tenant_id", "incident_id") REFERENCES "incidents"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "incident_actions" ADD CONSTRAINT "incident_actions_tenant_id_evidence_id_fkey" FOREIGN KEY ("tenant_id", "evidence_id") REFERENCES "evidence"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "catalogue_versions" ADD CONSTRAINT "catalogue_versions_framework_id_fkey" FOREIGN KEY ("framework_id") REFERENCES "regulatory_frameworks"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "requirements" ADD CONSTRAINT "requirements_catalogue_version_id_fkey" FOREIGN KEY ("catalogue_version_id") REFERENCES "catalogue_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "control_definitions" ADD CONSTRAINT "control_definitions_catalogue_version_id_fkey" FOREIGN KEY ("catalogue_version_id") REFERENCES "catalogue_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "control_definition_requirements" ADD CONSTRAINT "control_definition_requirements_control_definition_id_fkey" FOREIGN KEY ("control_definition_id") REFERENCES "control_definitions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "control_definition_requirements" ADD CONSTRAINT "control_definition_requirements_requirement_id_fkey" FOREIGN KEY ("requirement_id") REFERENCES "requirements"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "applicability_questions" ADD CONSTRAINT "applicability_questions_catalogue_version_id_fkey" FOREIGN KEY ("catalogue_version_id") REFERENCES "catalogue_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "template_versions" ADD CONSTRAINT "template_versions_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_catalogue_version_id_fkey" FOREIGN KEY ("catalogue_version_id") REFERENCES "catalogue_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "applicability_answers" ADD CONSTRAINT "applicability_answers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "applicability_answers" ADD CONSTRAINT "applicability_answers_tenant_id_assessment_id_fkey" FOREIGN KEY ("tenant_id", "assessment_id") REFERENCES "assessments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "applicability_answers" ADD CONSTRAINT "applicability_answers_question_id_fkey" FOREIGN KEY ("question_id") REFERENCES "applicability_questions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "controls" ADD CONSTRAINT "controls_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "controls" ADD CONSTRAINT "controls_tenant_id_assessment_id_fkey" FOREIGN KEY ("tenant_id", "assessment_id") REFERENCES "assessments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "controls" ADD CONSTRAINT "controls_control_definition_id_fkey" FOREIGN KEY ("control_definition_id") REFERENCES "control_definitions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "controls" ADD CONSTRAINT "controls_tenant_id_owner_user_id_fkey" FOREIGN KEY ("tenant_id", "owner_user_id") REFERENCES "memberships"("tenant_id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "control_status_events" ADD CONSTRAINT "control_status_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "control_status_events" ADD CONSTRAINT "control_status_events_tenant_id_control_id_fkey" FOREIGN KEY ("tenant_id", "control_id") REFERENCES "controls"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "readiness_results" ADD CONSTRAINT "readiness_results_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "readiness_results" ADD CONSTRAINT "readiness_results_tenant_id_assessment_id_fkey" FOREIGN KEY ("tenant_id", "assessment_id") REFERENCES "assessments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "readiness_results" ADD CONSTRAINT "readiness_results_catalogue_version_id_fkey" FOREIGN KEY ("catalogue_version_id") REFERENCES "catalogue_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_tenant_id_assignee_user_id_fkey" FOREIGN KEY ("tenant_id", "assignee_user_id") REFERENCES "memberships"("tenant_id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_tenant_id_control_id_fkey" FOREIGN KEY ("tenant_id", "control_id") REFERENCES "controls"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_tenant_id_owner_user_id_fkey" FOREIGN KEY ("tenant_id", "owner_user_id") REFERENCES "memberships"("tenant_id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_tenant_id_document_id_fkey" FOREIGN KEY ("tenant_id", "document_id") REFERENCES "documents"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_tenant_id_file_object_id_fkey" FOREIGN KEY ("tenant_id", "file_object_id") REFERENCES "file_objects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_controls" ADD CONSTRAINT "document_controls_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_controls" ADD CONSTRAINT "document_controls_tenant_id_document_id_fkey" FOREIGN KEY ("tenant_id", "document_id") REFERENCES "documents"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_controls" ADD CONSTRAINT "document_controls_tenant_id_control_id_fkey" FOREIGN KEY ("tenant_id", "control_id") REFERENCES "controls"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "file_objects" ADD CONSTRAINT "file_objects_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_tenant_id_file_object_id_fkey" FOREIGN KEY ("tenant_id", "file_object_id") REFERENCES "file_objects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence_links" ADD CONSTRAINT "evidence_links_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence_links" ADD CONSTRAINT "evidence_links_tenant_id_evidence_id_fkey" FOREIGN KEY ("tenant_id", "evidence_id") REFERENCES "evidence"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence_links" ADD CONSTRAINT "evidence_links_tenant_id_control_id_fkey" FOREIGN KEY ("tenant_id", "control_id") REFERENCES "controls"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence_links" ADD CONSTRAINT "evidence_links_tenant_id_task_id_fkey" FOREIGN KEY ("tenant_id", "task_id") REFERENCES "tasks"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence_links" ADD CONSTRAINT "evidence_links_tenant_id_finding_id_fkey" FOREIGN KEY ("tenant_id", "finding_id") REFERENCES "findings"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence_reviews" ADD CONSTRAINT "evidence_reviews_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence_reviews" ADD CONSTRAINT "evidence_reviews_tenant_id_evidence_id_fkey" FOREIGN KEY ("tenant_id", "evidence_id") REFERENCES "evidence"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence_reviews" ADD CONSTRAINT "evidence_reviews_tenant_id_reviewer_user_id_fkey" FOREIGN KEY ("tenant_id", "reviewer_user_id") REFERENCES "memberships"("tenant_id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audits" ADD CONSTRAINT "audits_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "findings" ADD CONSTRAINT "findings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "findings" ADD CONSTRAINT "findings_tenant_id_audit_id_fkey" FOREIGN KEY ("tenant_id", "audit_id") REFERENCES "audits"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "findings" ADD CONSTRAINT "findings_tenant_id_assessment_id_fkey" FOREIGN KEY ("tenant_id", "assessment_id") REFERENCES "assessments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "findings" ADD CONSTRAINT "findings_tenant_id_control_id_fkey" FOREIGN KEY ("tenant_id", "control_id") REFERENCES "controls"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "findings" ADD CONSTRAINT "findings_tenant_id_owner_user_id_fkey" FOREIGN KEY ("tenant_id", "owner_user_id") REFERENCES "memberships"("tenant_id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_checkpoints" ADD CONSTRAINT "ledger_checkpoints_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_snapshots" ADD CONSTRAINT "report_snapshots_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_snapshots" ADD CONSTRAINT "report_snapshots_tenant_id_assessment_id_fkey" FOREIGN KEY ("tenant_id", "assessment_id") REFERENCES "assessments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_snapshots" ADD CONSTRAINT "report_snapshots_tenant_id_file_object_id_fkey" FOREIGN KEY ("tenant_id", "file_object_id") REFERENCES "file_objects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_snapshots" ADD CONSTRAINT "report_snapshots_tenant_id_job_run_id_fkey" FOREIGN KEY ("tenant_id", "job_run_id") REFERENCES "job_runs"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integrations" ADD CONSTRAINT "integrations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "encrypted_credentials" ADD CONSTRAINT "encrypted_credentials_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "encrypted_credentials" ADD CONSTRAINT "encrypted_credentials_tenant_id_integration_id_fkey" FOREIGN KEY ("tenant_id", "integration_id") REFERENCES "integrations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_tenant_id_application_id_fkey" FOREIGN KEY ("tenant_id", "application_id") REFERENCES "applications"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_tenant_id_signing_secret_id_fkey" FOREIGN KEY ("tenant_id", "signing_secret_id") REFERENCES "encrypted_credentials"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_tenant_id_previous_signing_secret_id_fkey" FOREIGN KEY ("tenant_id", "previous_signing_secret_id") REFERENCES "encrypted_credentials"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_tenant_id_endpoint_id_fkey" FOREIGN KEY ("tenant_id", "endpoint_id") REFERENCES "webhook_endpoints"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_tenant_id_outbox_event_id_fkey" FOREIGN KEY ("tenant_id", "outbox_event_id") REFERENCES "outbox_events"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_runs" ADD CONSTRAINT "job_runs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "idempotency_records" ADD CONSTRAINT "idempotency_records_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
