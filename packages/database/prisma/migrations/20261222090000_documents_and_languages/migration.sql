-- M28 policies/documents and M35 languages.
--
-- 1. template_versions: an APPROVED or RETIRED version records who approved it and when (the existing
--    trigger app_guard_approved_version() already freezes it once APPROVED); the content hash is a
--    SHA-256 hex; template codes are short identifiers.
-- 2. document_versions: workflow columns (submitted, self-approved, published, return note, the template
--    version a draft was generated from) and the rules that hold below the application:
--      - a version is either generated content or an uploaded file, never both or neither;
--      - an approved version has a submitter and an approver, and self_approved says, truthfully,
--        whether they are the same person (a one-person workspace records its self-approval explicitly);
--      - published only after approval, by someone;
--      - approved content is immutable; the only later change is the write-once publish stamp;
--      - an uploaded file can be approved only once its malware scan is CLEAN.
-- 3. tenant_languages: locale tags are well formed; an enabled language records who enabled it.
-- 4. app_reminder_candidates(): adds documents whose review date is near (ids and dates only).
-- 5. Document exports (PDF and Markdown) are report jobs: report type DOCUMENT, format MARKDOWN.

-- ---------------------------------------------------------------------------
-- 1. Templates
-- ---------------------------------------------------------------------------
ALTER TABLE templates ADD CONSTRAINT ck_template_code
  CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$');
ALTER TABLE template_versions ADD CONSTRAINT ck_template_version_approval
  CHECK (status::text = 'DRAFT' OR (approved_by_id IS NOT NULL AND approved_at IS NOT NULL));
ALTER TABLE template_versions ADD CONSTRAINT ck_template_version_hash
  CHECK (content_hash ~ '^[0-9a-f]{64}$');
ALTER TABLE template_versions ADD CONSTRAINT ck_template_version_positive
  CHECK (version >= 1);

-- ---------------------------------------------------------------------------
-- 2. Documents
-- ---------------------------------------------------------------------------
ALTER TABLE document_versions
  ADD COLUMN template_version_id uuid,
  ADD COLUMN submitted_at timestamp(3),
  ADD COLUMN submitted_by_id uuid,
  ADD COLUMN self_approved boolean NOT NULL DEFAULT false,
  ADD COLUMN published_at timestamp(3),
  ADD COLUMN published_by_id uuid,
  ADD COLUMN review_note text;

ALTER TABLE document_versions ADD CONSTRAINT document_versions_template_version_id_fkey
  FOREIGN KEY (template_version_id) REFERENCES template_versions(id) ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE document_versions ADD CONSTRAINT ck_document_version_source
  CHECK ((content IS NOT NULL) <> (file_object_id IS NOT NULL));
ALTER TABLE document_versions ADD CONSTRAINT ck_document_version_hash
  CHECK (content_hash ~ '^[0-9a-f]{64}$' OR (file_object_id IS NOT NULL AND content_hash = ''));
ALTER TABLE document_versions ADD CONSTRAINT ck_document_version_submitted
  CHECK ((submitted_at IS NULL) = (submitted_by_id IS NULL));
ALTER TABLE document_versions ADD CONSTRAINT ck_document_version_approval
  CHECK (approved_at IS NULL
         OR (approved_by_id IS NOT NULL
             AND submitted_at IS NOT NULL
             AND self_approved = (approved_by_id = submitted_by_id)
             AND content_hash <> ''));
ALTER TABLE document_versions ADD CONSTRAINT ck_document_version_unapproved_not_self
  CHECK (approved_at IS NOT NULL OR self_approved = false);
ALTER TABLE document_versions ADD CONSTRAINT ck_document_version_published
  CHECK ((published_at IS NULL) = (published_by_id IS NULL)
         AND (published_at IS NULL OR approved_at IS NOT NULL));
ALTER TABLE document_versions ADD CONSTRAINT ck_document_version_positive
  CHECK (version >= 1);

ALTER TABLE documents ADD CONSTRAINT ck_document_version_no
  CHECK (current_version_no >= 0);

CREATE INDEX documents_tenant_id_status_idx ON documents (tenant_id, status);
CREATE INDEX documents_tenant_id_review_due_at_idx ON documents (tenant_id, review_due_at);

-- Replaces the guard from migration 0002 (same name, so the existing trigger uses it).
CREATE OR REPLACE FUNCTION app_guard_document_version() RETURNS trigger
  LANGUAGE plpgsql
AS $$
DECLARE
  v_scan text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.approved_at IS NOT NULL THEN
      RAISE EXCEPTION 'document version % is approved and immutable; create a new version', OLD.id
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.approved_at IS NOT NULL THEN
    -- The one change after approval: publishing it, once.
    IF OLD.published_at IS NULL AND NEW.published_at IS NOT NULL
       AND (to_jsonb(NEW) - 'published_at' - 'published_by_id')
           = (to_jsonb(OLD) - 'published_at' - 'published_by_id') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'document version % is approved and immutable; create a new version', OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF NEW.approved_at IS NOT NULL AND NEW.file_object_id IS NOT NULL THEN
    SELECT f.scan_status::text INTO v_scan
      FROM file_objects f
     WHERE f.tenant_id = NEW.tenant_id AND f.id = NEW.file_object_id;
    IF v_scan IS DISTINCT FROM 'CLEAN' THEN
      RAISE EXCEPTION 'document version % cannot be approved: its file is not scanned CLEAN', NEW.id
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- ---------------------------------------------------------------------------
-- 3. Tenant languages
-- ---------------------------------------------------------------------------
ALTER TABLE tenant_languages ADD CONSTRAINT ck_tenant_language_locale
  CHECK (locale ~ '^[a-z]{2,3}(-[A-Z][a-z]{3})?(-[A-Z]{2})?$');
ALTER TABLE tenant_languages ADD CONSTRAINT ck_tenant_language_approval
  CHECK (NOT is_approved OR (approved_by_id IS NOT NULL AND approved_at IS NOT NULL));

-- ---------------------------------------------------------------------------
-- 4. Reminder discovery: documents due for review (ids and dates only)
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION app_reminder_candidates(timestamp, integer, integer, integer) FROM dpdp_app;
DROP FUNCTION app_reminder_candidates(timestamp, integer, integer, integer);

CREATE FUNCTION app_reminder_candidates(
  p_now timestamp, p_trial_window_hours integer, p_request_ttl_hours integer, p_request_window_hours integer,
  p_document_window_days integer)
  RETURNS TABLE (tenant_id uuid, kind text, item_id uuid, due_at timestamp)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT s.tenant_id, 'trial_ending'::text, s.id, s.trial_ends_at
    FROM subscriptions s JOIN tenants t ON t.id = s.tenant_id
   WHERE s.status = 'TRIALING'
     AND s.trial_ends_at > p_now
     AND s.trial_ends_at <= p_now + make_interval(hours => p_trial_window_hours)
     AND t.status NOT IN ('CLOSED', 'SUSPENDED')
  UNION ALL
  SELECT g.tenant_id, 'support_request_lapsing'::text, g.id,
         g.requested_at + make_interval(hours => p_request_ttl_hours)
    FROM support_access_grants g JOIN tenants t ON t.id = g.tenant_id
   WHERE g.status = 'REQUESTED'
     AND g.requested_at + make_interval(hours => p_request_ttl_hours) > p_now
     AND g.requested_at + make_interval(hours => p_request_ttl_hours)
         <= p_now + make_interval(hours => p_request_window_hours)
     AND t.status NOT IN ('CLOSED')
  UNION ALL
  -- Approved or published documents whose review date falls within the window, or passed it in the
  -- last 30 days (an overdue review is still reminded once; the worker's dedupe key holds the date).
  SELECT d.tenant_id, 'document_review_due'::text, d.id, d.review_due_at
    FROM documents d JOIN tenants t ON t.id = d.tenant_id
   WHERE d.status IN ('APPROVED', 'PUBLISHED')
     AND d.review_due_at IS NOT NULL
     AND d.review_due_at <= p_now + make_interval(days => p_document_window_days)
     AND d.review_due_at > p_now - interval '30 days'
     AND t.status NOT IN ('CLOSED', 'SUSPENDED')
$$;
REVOKE ALL ON FUNCTION app_reminder_candidates(timestamp, integer, integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_reminder_candidates(timestamp, integer, integer, integer, integer) TO dpdp_app;

-- ---------------------------------------------------------------------------
-- 5. Document exports go through the reports worker
-- ---------------------------------------------------------------------------
ALTER TYPE "ReportType" ADD VALUE IF NOT EXISTS 'DOCUMENT';
ALTER TYPE "ReportFormat" ADD VALUE IF NOT EXISTS 'MARKDOWN';
