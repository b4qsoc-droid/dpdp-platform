-- Control separation of duties (product owner decision, 21 Dec 2026). Owner: D1.
--
-- Verifying a control must be done by someone other than the person who submitted it for review, when
-- the workspace has two or more active CLIENT_ADMIN / PRIVACY_OFFICER members. In a one-approver
-- workspace the submitter may verify, but only by confirming it explicitly, and the row records
-- self_verified = true (the same pattern as document approval, M28).
--
-- 1. controls.review_submitted_by_id, verified_by_id, self_verified.
-- 2. Backfill from the status history (control_status_events).
-- 3. CHECKs that keep self_verified truthful and the verifier tied to a verified state.
-- 4. app_guard_control_review(): the rule below the application. The two person columns are written by
--    the trigger from the session user (app.user_id, set by withTenant), never taken from the caller;
--    self_verified is the caller's confirmation and is accepted only where the rule allows it.
--    A control can also no longer be CREATED as VERIFIED or EXPIRED: only review gets it there.

-- ---------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------
ALTER TABLE controls
  ADD COLUMN review_submitted_by_id uuid,
  ADD COLUMN verified_by_id uuid,
  ADD COLUMN self_verified boolean NOT NULL DEFAULT false;

-- ---------------------------------------------------------------------------
-- 2. Backfill (no trigger exists yet). Legacy self-verifications are recorded truthfully as such.
-- ---------------------------------------------------------------------------
UPDATE controls c
   SET review_submitted_by_id = (
         SELECT e.actor_id
           FROM control_status_events e
          WHERE e.tenant_id = c.tenant_id AND e.control_id = c.id
            AND e.to_status = 'IN_REVIEW' AND e.from_status IS DISTINCT FROM 'IN_REVIEW'
            AND e.actor_type = 'USER'
          ORDER BY e.occurred_at DESC, e.id DESC
          LIMIT 1)
 WHERE c.status IN ('IN_REVIEW', 'VERIFIED', 'EXPIRED');

UPDATE controls c
   SET verified_by_id = (
         SELECT e.actor_id
           FROM control_status_events e
          WHERE e.tenant_id = c.tenant_id AND e.control_id = c.id
            AND e.to_status = 'VERIFIED' AND e.actor_type = 'USER'
          ORDER BY e.occurred_at DESC, e.id DESC
          LIMIT 1)
 WHERE c.status IN ('VERIFIED', 'EXPIRED');

UPDATE controls
   SET self_verified = true
 WHERE verified_by_id IS NOT NULL AND verified_by_id = review_submitted_by_id;

-- ---------------------------------------------------------------------------
-- 3. Constraints
-- ---------------------------------------------------------------------------
ALTER TABLE controls ADD CONSTRAINT ck_control_self_verified
  CHECK (NOT self_verified OR (verified_by_id IS NOT NULL AND verified_by_id = review_submitted_by_id));
ALTER TABLE controls ADD CONSTRAINT ck_control_verifier_when_verified
  CHECK (status IN ('VERIFIED', 'EXPIRED') OR (verified_by_id IS NULL AND NOT self_verified));

-- ---------------------------------------------------------------------------
-- 4. Guard trigger
--    SECURITY DEFINER (owner, fixed search_path) so the approver count sees every membership of the
--    row's own workspace whatever the caller's row-level security; it counts only NEW.tenant_id.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_guard_control_review() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_actor uuid := app_current_user();
  v_approvers integer;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status IN ('VERIFIED', 'EXPIRED') THEN
      RAISE EXCEPTION 'control % cannot be created as %: a control is verified only through review',
        NEW.id, NEW.status USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.review_submitted_by_id IS NOT NULL OR NEW.verified_by_id IS NOT NULL OR NEW.self_verified THEN
      RAISE EXCEPTION 'control %: who submitted and who verified it are recorded by the database', NEW.id
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.status = 'IN_REVIEW' THEN
      NEW.review_submitted_by_id := v_actor;
    END IF;
    RETURN NEW;
  END IF;

  -- The person columns are never written by the caller.
  IF NEW.review_submitted_by_id IS DISTINCT FROM OLD.review_submitted_by_id
     OR NEW.verified_by_id IS DISTINCT FROM OLD.verified_by_id THEN
    RAISE EXCEPTION 'control %: who submitted and who verified it are recorded by the database', NEW.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    IF NEW.self_verified IS DISTINCT FROM OLD.self_verified THEN
      RAISE EXCEPTION 'control %: self_verified changes only with a verification', NEW.id
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status = 'IN_REVIEW' THEN
    -- A person submitting becomes the submitter. The system putting a control back in review (evidence
    -- rejected) keeps the last person who submitted it.
    NEW.review_submitted_by_id := COALESCE(v_actor, OLD.review_submitted_by_id);
    NEW.verified_by_id := NULL;
    NEW.self_verified := false;
  ELSIF NEW.status = 'VERIFIED' THEN
    IF v_actor IS NULL THEN
      RAISE EXCEPTION 'control %: a verification needs a signed-in person (app.user_id)', NEW.id
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    NEW.verified_by_id := v_actor;
    IF v_actor = OLD.review_submitted_by_id THEN
      SELECT count(*) INTO v_approvers
        FROM memberships m
       WHERE m.tenant_id = NEW.tenant_id
         AND m.status = 'ACTIVE'
         AND m.role IN ('CLIENT_ADMIN', 'PRIVACY_OFFICER');
      IF v_approvers > 1 THEN
        RAISE EXCEPTION 'control %: verifier_must_differ: the person who submitted it for review cannot verify it', NEW.id
          USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      IF NOT NEW.self_verified THEN
        RAISE EXCEPTION 'control %: self_verification_unconfirmed: the only approver must confirm verifying their own submission', NEW.id
          USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    ELSIF NEW.self_verified THEN
      RAISE EXCEPTION 'control %: self_verified is true only when the submitter verifies it', NEW.id
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  ELSIF NEW.status = 'EXPIRED' THEN
    -- Keeps the record of the verification it expired from.
    IF NEW.self_verified IS DISTINCT FROM OLD.self_verified THEN
      RAISE EXCEPTION 'control %: self_verified changes only with a verification', NEW.id
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  ELSE
    NEW.verified_by_id := NULL;
    NEW.self_verified := false;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER trg_controls_review_guard
  BEFORE INSERT OR UPDATE ON controls
  FOR EACH ROW EXECUTE FUNCTION app_guard_control_review();
