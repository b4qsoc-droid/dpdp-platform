-- =============================================================================
-- 0007 M03 subscriptions/entitlements + M01 Super Admin.
--
-- Why a migration is needed (nothing here is cosmetic):
--  1. tenants.suspended_from_status: reactivation must restore the status the tenant had, and the
--     tenant row had nowhere to keep it (a suspended PROVISIONED tenant must not come back ACTIVE).
--  2. support_access_grants.requested_duration_minutes: the staff request names a duration (max 8 h)
--     but starts_at/expires_at are only known when the client admin approves.
--  3. Privileges: until now dpdp_app could INSERT/UPDATE/DELETE entitlement_overrides, UPDATE
--     subscriptions and INSERT support_access_grants, so a tenant-side bug could grant itself
--     entitlements or approve its own staff's access. Entitlements and plans are platform-operator
--     data; support grants are requested by staff and decided by the tenant, never the other way round.
--     app_apply_tenant_rls() is replaced so that re-running it in later migrations keeps this.
--  4. A trigger that makes support grants a one-way state machine with immutable request fields.
--  5. dpdp_platform may DELETE entitlement_overrides (remove an override) but can no longer UPDATE
--     support grants, and may only INSERT them as REQUESTED (RLS WITH CHECK).
--  6. app_platform_tenant_audit(): the only way platform staff write to a tenant's audit ledger
--     (one whitelisted action), so the tenant sees the request. dpdp_platform has no table grant on
--     audit_events (verify-security S7) and keeps none.
--  7. app_verify_platform_audit_chain(): the platform ledger verifier (the tenant and consent
--     verifiers exist since 0002).
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1 and 2. New columns
-- ---------------------------------------------------------------------------
ALTER TABLE "tenants" ADD COLUMN "suspended_from_status" "TenantStatus";

ALTER TABLE "support_access_grants" ADD COLUMN "requested_duration_minutes" INTEGER;
UPDATE "support_access_grants" SET "requested_duration_minutes" = 60 WHERE "requested_duration_minutes" IS NULL;
ALTER TABLE "support_access_grants" ALTER COLUMN "requested_duration_minutes" SET NOT NULL;
ALTER TABLE support_access_grants ADD CONSTRAINT ck_support_grant_duration
  CHECK (requested_duration_minutes BETWEEN 1 AND 480);

-- ---------------------------------------------------------------------------
-- 3. dpdp_app privileges on platform-managed tenant tables.
--    Same function as 0002 plus a `restricted` list. Still idempotent.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_apply_tenant_rls() RETURNS void
  LANGUAGE plpgsql
AS $$
DECLARE
  r record;
  -- Append-only for dpdp_app: SELECT + INSERT only.
  append_only text[] := ARRAY[
    'audit_events', 'consent_events', 'consent_receipts', 'processing_decisions',
    'privacy_request_events', 'grievance_events', 'control_status_events',
    'ledger_checkpoints'
  ];
  -- Written by the platform operator (or by provisioning), only read or narrowly changed by the tenant.
  restricted jsonb := jsonb_build_object(
    'entitlement_overrides', 'SELECT',
    'subscriptions', 'SELECT, INSERT',
    'support_access_grants', 'SELECT, UPDATE'
  );
BEGIN
  FOR r IN
    SELECT c.relname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
     WHERE n.nspname = 'public' AND c.relkind = 'r'
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', r.relname);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', r.relname);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I AS PERMISSIVE FOR ALL TO dpdp_app '
      'USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant())',
      r.relname);
    EXECUTE format('REVOKE ALL ON %I FROM dpdp_app', r.relname);
    IF r.relname = ANY (append_only) THEN
      EXECUTE format('GRANT SELECT, INSERT ON %I TO dpdp_app', r.relname);
    ELSIF restricted ->> r.relname IS NOT NULL THEN
      EXECUTE format('GRANT %s ON %I TO dpdp_app', restricted ->> r.relname, r.relname);
    ELSE
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO dpdp_app', r.relname);
    END IF;
  END LOOP;
END
$$;

SELECT app_apply_tenant_rls();

-- ---------------------------------------------------------------------------
-- 5. dpdp_platform on entitlements and support grants
-- ---------------------------------------------------------------------------
GRANT DELETE ON entitlement_overrides TO dpdp_platform;

REVOKE UPDATE ON support_access_grants FROM dpdp_platform;
DROP POLICY IF EXISTS platform_all ON support_access_grants;
DROP POLICY IF EXISTS platform_read ON support_access_grants;
CREATE POLICY platform_read ON support_access_grants FOR SELECT TO dpdp_platform USING (true);
DROP POLICY IF EXISTS platform_request ON support_access_grants;
CREATE POLICY platform_request ON support_access_grants FOR INSERT TO dpdp_platform
  WITH CHECK (
    status = 'REQUESTED' AND allow_write = false
    AND decided_by_id IS NULL AND decided_at IS NULL
    AND starts_at IS NULL AND expires_at IS NULL AND revoked_at IS NULL
    AND staff_user_id = app_current_user()
  );

-- ---------------------------------------------------------------------------
-- 4. Support grants are a one-way state machine (runtime roles only; the owner can still repair data)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_guard_support_grant() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  IF current_user NOT IN ('dpdp_app', 'dpdp_platform') THEN
    RETURN NEW;
  END IF;
  IF (NEW.tenant_id, NEW.staff_user_id, NEW.reason, NEW.requested_at, NEW.requested_duration_minutes)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.staff_user_id, OLD.reason, OLD.requested_at, OLD.requested_duration_minutes) THEN
    RAISE EXCEPTION 'support access request fields are immutable'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status::text IN ('DENIED', 'REVOKED', 'EXPIRED') THEN
    RAISE EXCEPTION 'support access grant % is % and frozen', OLD.id, OLD.status
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status::text = 'REQUESTED' THEN
    IF NEW.status::text NOT IN ('APPROVED', 'DENIED') THEN
      RAISE EXCEPTION 'a requested support access grant can only be approved or denied'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.status::text = 'APPROVED'
       AND NEW.expires_at > NEW.starts_at + make_interval(mins => NEW.requested_duration_minutes) THEN
      RAISE EXCEPTION 'approved support access cannot outlast the requested duration'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  ELSIF OLD.status::text = 'APPROVED' THEN
    IF NEW.status::text NOT IN ('REVOKED', 'EXPIRED') THEN
      RAISE EXCEPTION 'an approved support access grant can only be revoked or expire'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF (NEW.allow_write, NEW.decided_by_id, NEW.decided_at, NEW.starts_at, NEW.expires_at)
       IS DISTINCT FROM
       (OLD.allow_write, OLD.decided_by_id, OLD.decided_at, OLD.starts_at, OLD.expires_at) THEN
      RAISE EXCEPTION 'the approved window and scope cannot change'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.status::text = 'REVOKED' AND NEW.revoked_at IS NULL THEN
      RAISE EXCEPTION 'a revoked grant needs revoked_at'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS trg_support_access_grants_guard ON support_access_grants;
CREATE TRIGGER trg_support_access_grants_guard BEFORE UPDATE ON support_access_grants
  FOR EACH ROW EXECUTE FUNCTION app_guard_support_grant();

-- ---------------------------------------------------------------------------
-- 6. Platform staff -> tenant audit ledger (one whitelisted action)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_platform_tenant_audit(
  p_tenant uuid, p_action text, p_target uuid, p_request_id text, p_ip_hash text, p_metadata jsonb)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_user uuid := app_current_user();
BEGIN
  IF p_action NOT IN ('support_access.requested') THEN
    RAISE EXCEPTION 'action % may not be written to a tenant ledger by platform staff', p_action
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_user IS NULL OR NOT EXISTS (
       SELECT 1 FROM platform_staff s WHERE s.user_id = v_user AND s.is_active) THEN
    RAISE EXCEPTION 'active platform staff required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The grant must exist, belong to this tenant and to this staff member.
  IF NOT EXISTS (
       SELECT 1 FROM support_access_grants g
        WHERE g.id = p_target AND g.tenant_id = p_tenant AND g.staff_user_id = v_user) THEN
    RAISE EXCEPTION 'unknown support access grant' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO audit_events (id, tenant_id, actor_type, actor_id, action, target_type, target_id,
                            request_id, ip_hash, metadata)
  VALUES (uuidv7(), p_tenant, 'PLATFORM_STAFF', v_user, p_action, 'support_access_grant', p_target,
          p_request_id, p_ip_hash, coalesce(p_metadata, '{}'::jsonb));
END
$$;
REVOKE ALL ON FUNCTION app_platform_tenant_audit(uuid, text, uuid, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_platform_tenant_audit(uuid, text, uuid, text, text, jsonb) TO dpdp_platform;

-- ---------------------------------------------------------------------------
-- 7. Platform ledger verifier (runs as the caller; dpdp_platform can read platform_audit_events)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_verify_platform_audit_chain()
  RETURNS TABLE (ok boolean, checked bigint, first_bad_seq bigint)
  LANGUAGE sql STABLE
AS $$
  WITH ordered AS (
    SELECT e AS rec, e.seq, e.hash, e.prev_hash,
           lag(e.hash) OVER (ORDER BY e.seq) AS expected_prev,
           lag(e.seq) OVER (ORDER BY e.seq) AS prev_seq
      FROM platform_audit_events e
  ), bad AS (
    SELECT seq FROM ordered
     WHERE hash <> app_platform_audit_event_hash(rec)
        OR prev_hash <> coalesce(expected_prev, repeat('0', 64))
        OR seq <> coalesce(prev_seq, 0) + 1
  )
  SELECT (SELECT count(*) FROM bad) = 0, (SELECT count(*) FROM ordered), (SELECT min(seq) FROM bad)
$$;
REVOKE ALL ON FUNCTION app_verify_platform_audit_chain() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_verify_platform_audit_chain() TO dpdp_platform;
