-- Compliance engine (M27 assessment, M36 Rule 6 structure, M37 tasks, M40 readiness).
--
-- 1. control_definitions: the Rule 6 sub-clause tag and the applicability rule that maps
--    questionnaire answers to the control (both are catalogue content, frozen with the version).
-- 2. tasks.dedupe_key: makes "one generated task per control" idempotent under concurrency.
-- 3. catalogue_versions: a published (APPROVED) version can only move to RETIRED, and nothing
--    else about it can change; only a DRAFT can be deleted. The content tables were already frozen
--    by app_guard_catalogue_content(), but without this a version could be put back to DRAFT.
-- 4. assessments: an assessment can only be pinned to an APPROVED catalogue version.

ALTER TABLE control_definitions
  ADD COLUMN rule6_clause text,
  ADD COLUMN applicability_rule jsonb;
ALTER TABLE control_definitions ADD CONSTRAINT ck_control_def_rule6_clause
  CHECK (rule6_clause IS NULL OR rule6_clause IN ('a', 'b', 'c', 'd', 'e', 'f', 'g'));

ALTER TABLE tasks ADD COLUMN dedupe_key text;
CREATE UNIQUE INDEX tasks_tenant_id_dedupe_key_key ON tasks (tenant_id, dedupe_key);

CREATE OR REPLACE FUNCTION app_guard_catalogue_version() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status::text <> 'DRAFT' THEN
      RAISE EXCEPTION 'catalogue version % is % and cannot be deleted', OLD.id, OLD.status
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status::text = 'DRAFT' THEN
    IF NEW.status::text = 'RETIRED' THEN
      RAISE EXCEPTION 'a DRAFT catalogue version cannot be retired (delete it instead)'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.status::text = 'APPROVED' AND (NEW.approved_by_id IS NULL OR NEW.approved_at IS NULL) THEN
      RAISE EXCEPTION 'publishing a catalogue version records who approved it and when'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;

  -- APPROVED or RETIRED: immutable, apart from APPROVED -> RETIRED.
  IF OLD.status::text = 'APPROVED' AND NEW.status::text = 'RETIRED'
     AND NEW.id = OLD.id
     AND NEW.framework_id = OLD.framework_id
     AND NEW.version = OLD.version
     AND NEW.legal_source_note = OLD.legal_source_note
     AND NEW.effective_at IS NOT DISTINCT FROM OLD.effective_at
     AND NEW.approved_by_id IS NOT DISTINCT FROM OLD.approved_by_id
     AND NEW.approved_at IS NOT DISTINCT FROM OLD.approved_at THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'catalogue version % is % and is immutable', OLD.id, OLD.status
    USING ERRCODE = 'integrity_constraint_violation';
END
$$;
DROP TRIGGER IF EXISTS trg_catalogue_versions_guard ON catalogue_versions;
CREATE TRIGGER trg_catalogue_versions_guard BEFORE UPDATE OR DELETE ON catalogue_versions
  FOR EACH ROW EXECUTE FUNCTION app_guard_catalogue_version();

CREATE OR REPLACE FUNCTION app_guard_assessment_catalogue() RETURNS trigger
  LANGUAGE plpgsql
AS $$
DECLARE
  v_status text;
BEGIN
  SELECT status::text INTO v_status FROM catalogue_versions WHERE id = NEW.catalogue_version_id;
  IF v_status IS DISTINCT FROM 'APPROVED' THEN
    RAISE EXCEPTION 'an assessment can only be pinned to an APPROVED catalogue version'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS trg_assessments_catalogue_approved ON assessments;
CREATE TRIGGER trg_assessments_catalogue_approved BEFORE INSERT ON assessments
  FOR EACH ROW EXECUTE FUNCTION app_guard_assessment_catalogue();

SELECT app_apply_tenant_rls();
