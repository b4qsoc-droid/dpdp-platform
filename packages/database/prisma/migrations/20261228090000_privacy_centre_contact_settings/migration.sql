-- M14 (D2): privacy centre contact settings. Proposed by D2, needs D1 review.
--
--  1. tenant_profiles gains the postal address and the grievance officer (name, email). Like the existing
--     privacy contact they are personal data: the app stores them sealed (`enc1:<base64>`, EnvelopeCipher),
--     so the columns stay plain text. Nullable, no default: nothing is invented.
--  2. rights_response_days: the existing "> 0" check gains an upper bound of 365 (a sane maximum; the
--     value itself is still set by the tenant and stays NULL until then).

ALTER TABLE "tenant_profiles" ADD COLUMN "privacy_contact_address" TEXT;
ALTER TABLE "tenant_profiles" ADD COLUMN "grievance_officer_name" TEXT;
ALTER TABLE "tenant_profiles" ADD COLUMN "grievance_officer_email" TEXT;

ALTER TABLE "tenant_profiles" DROP CONSTRAINT ck_tenant_rights_response_days;
ALTER TABLE "tenant_profiles" ADD CONSTRAINT ck_tenant_rights_response_days
  CHECK (rights_response_days IS NULL OR (rights_response_days > 0 AND rights_response_days <= 365));
