-- M10 (D2): per-application subject-signing secrets. The client's backend signs a short-lived token with
-- one of them for every browser (site key) withdrawal, so holding the public site key is not enough to
-- withdraw someone's consent. The server must recompute the HMAC, so secret_enc is the secret ENCRYPTED
-- by the application (EnvelopeCipher, context "<tenant_id>:subject_signing_secrets.secret_enc"), never
-- hashed and never logged. kid is the non-secret key id; revoked_at null = active. Needs D1 review.


-- CreateTable
CREATE TABLE "subject_signing_secrets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "kid" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "secret_enc" BYTEA NOT NULL,
    "rotated_from_id" UUID,
    "revoked_at" TIMESTAMP(3),
    "revoked_by_id" UUID,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subject_signing_secrets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "subject_signing_secrets_tenant_id_application_id_idx" ON "subject_signing_secrets"("tenant_id", "application_id");

-- CreateIndex
CREATE UNIQUE INDEX "subject_signing_secrets_tenant_id_id_key" ON "subject_signing_secrets"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "subject_signing_secrets_tenant_id_kid_key" ON "subject_signing_secrets"("tenant_id", "kid");

-- AddForeignKey
ALTER TABLE "subject_signing_secrets" ADD CONSTRAINT "subject_signing_secrets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subject_signing_secrets" ADD CONSTRAINT "subject_signing_secrets_tenant_id_application_id_fkey" FOREIGN KEY ("tenant_id", "application_id") REFERENCES "applications"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


SELECT app_apply_tenant_rls();
