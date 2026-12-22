-- M14 (D2): one-time email challenges for the public privacy centre. Proposed by D2, needs D1 review.
-- identity_verifications requires a request_id, which does not exist before a Data Principal
-- has verified their email, so this is a dedicated table (no email or code is stored, only hashes).

CREATE TYPE "PortalPurpose" AS ENUM ('MANAGE_CONSENT', 'PRIVACY_REQUEST', 'GRIEVANCE');
-- CreateTable
CREATE TABLE "portal_verifications" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "purpose" "PortalPurpose" NOT NULL,
    "method" "IdentityVerificationMethod" NOT NULL DEFAULT 'EMAIL_OTP',
    "status" "VerificationStatus" NOT NULL DEFAULT 'PENDING',
    "email_hash" TEXT NOT NULL,
    "subject_ref_hash" TEXT NOT NULL,
    "lookup_refs" JSONB NOT NULL,
    "challenge_hash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "verified_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "portal_verifications_pkey" PRIMARY KEY ("id")
);
-- CreateIndex
CREATE INDEX "portal_verifications_tenant_id_email_hash_created_at_idx" ON "portal_verifications"("tenant_id", "email_hash", "created_at");
-- CreateIndex
CREATE UNIQUE INDEX "portal_verifications_tenant_id_id_key" ON "portal_verifications"("tenant_id", "id");
-- AddForeignKey
ALTER TABLE "portal_verifications" ADD CONSTRAINT "portal_verifications_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

SELECT app_apply_tenant_rls();
