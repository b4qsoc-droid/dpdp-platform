-- =============================================================================
-- 0006: agreement text in the database.
--
-- agreement_documents held only a hash and an optional object key, and no object storage exists
-- yet, so a user could not read what they were asked to accept. `body` stores the text.
--
-- Immutability needs no new trigger: trg_agreement_documents_guard (migration 0002) already
-- blocks every UPDATE and DELETE on this table, so the body is write-once at INSERT.
-- The CHECK keeps content_hash honest: when a body is stored, the hash must be the SHA-256
-- (hex) of its UTF-8 bytes. Existing rows have no body and are unaffected.
-- =============================================================================
ALTER TABLE "agreement_documents" ADD COLUMN "body" TEXT;

ALTER TABLE agreement_documents ADD CONSTRAINT ck_agreement_body_hash
  CHECK (body IS NULL OR content_hash = encode(sha256(convert_to(body, 'UTF8')), 'hex'));
