-- =============================================================================
-- M33 notifications + outbox delivery worker + PR 2 follow-up (trial-only tenant subscriptions).
--
-- Why a migration is needed:
--  1. outbox_events.next_attempt_at / dead_lettered_at: the relay retries with exponential backoff
--     and dead-letters after N attempts. The table only had attempts and last_error.
--  2. The relay must find undispatched events of EVERY tenant, but outbox_events is under RLS and a
--     worker has no tenant context before it knows which tenant to enter. Two narrow SECURITY DEFINER
--     functions (claim, resolve) do that and return ids only, never the payload. The payload is read
--     later, inside withTenantJob. EXECUTE is granted to dpdp_app only.
--  3. dpdp_app can no longer UPDATE or DELETE outbox_events directly: an event can only be created by
--     a tenant request and only be resolved through app_outbox_resolve().
--  4. last_error on outbox_events, notifications and job_runs must be a short machine code
--     (CHECK), so an SMTP error text with an address in it can never be stored.
--  5. app_notification_email(): the single path by which a worker obtains a recipient address, at
--     send time, for a member of the current tenant or for the staff member holding a grant in it.
--  6. app_reminder_candidates(): cross-tenant discovery for the daily reminder scan (ids and dates only).
--  7. app_platform_outbox(): platform staff run in the dpdp_platform role, which has no table access
--     to tenant data. This is the one whitelisted way their actions (suspend, reactivate, subscription
--     change, support access request) write an outbox event for the tenant.
--  8. PR 2 follow-up: a tenant context may only INSERT a TRIALING subscription on a trial plan, so a
--     tenant-side bug cannot create itself an ACTIVE paid subscription.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Relay bookkeeping
-- ---------------------------------------------------------------------------
ALTER TABLE "outbox_events" ADD COLUMN "next_attempt_at" TIMESTAMP(3);
ALTER TABLE "outbox_events" ADD COLUMN "dead_lettered_at" TIMESTAMP(3);

ALTER TABLE outbox_events ADD CONSTRAINT ck_outbox_not_both_dispatched_and_dead
  CHECK (dispatched_at IS NULL OR dead_lettered_at IS NULL);

-- ---------------------------------------------------------------------------
-- 4. Error columns hold codes, never text
-- ---------------------------------------------------------------------------
ALTER TABLE outbox_events ADD CONSTRAINT ck_outbox_last_error_code
  CHECK (last_error IS NULL OR last_error ~ '^[a-z0-9_]{1,64}$');
ALTER TABLE notifications ADD CONSTRAINT ck_notification_last_error_code
  CHECK (last_error IS NULL OR last_error ~ '^[a-z0-9_]{1,64}$');
ALTER TABLE job_runs ADD CONSTRAINT ck_job_run_error_code
  CHECK (error IS NULL OR error ~ '^[a-z0-9_]{1,64}$');

-- ---------------------------------------------------------------------------
-- 3. dpdp_app privileges (same function as 0007, plus outbox_events)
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
    'support_access_grants', 'SELECT, UPDATE',
    -- Created by the request, resolved only through app_outbox_resolve().
    'outbox_events', 'SELECT, INSERT'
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
-- 2. Outbox relay: claim and resolve (ids only; the lock lives in the caller's transaction)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_outbox_claim(p_limit integer)
  RETURNS TABLE (id uuid, tenant_id uuid, event_type text, attempts integer, occurred_at timestamp)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
    RAISE EXCEPTION 'batch size must be between 1 and 500';
  END IF;
  RETURN QUERY
  SELECT e.id, e.tenant_id, e.event_type, e.attempts, e.occurred_at
    FROM outbox_events e
   WHERE e.dispatched_at IS NULL
     AND e.dead_lettered_at IS NULL
     AND (e.next_attempt_at IS NULL OR e.next_attempt_at <= timezone('UTC', now()))
   ORDER BY e.occurred_at, e.id
   LIMIT p_limit
   FOR UPDATE SKIP LOCKED;
END
$$;
REVOKE ALL ON FUNCTION app_outbox_claim(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_outbox_claim(integer) TO dpdp_app;

CREATE OR REPLACE FUNCTION app_outbox_resolve(p_id uuid, p_outcome text, p_error text, p_retry_at timestamp)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamp := timezone('UTC', now());
BEGIN
  IF p_outcome = 'dispatched' THEN
    UPDATE outbox_events SET dispatched_at = v_now, attempts = attempts + 1,
           last_error = NULL, next_attempt_at = NULL
     WHERE id = p_id AND dispatched_at IS NULL AND dead_lettered_at IS NULL;
  ELSIF p_outcome = 'retry' THEN
    UPDATE outbox_events SET attempts = attempts + 1, last_error = p_error, next_attempt_at = p_retry_at
     WHERE id = p_id AND dispatched_at IS NULL AND dead_lettered_at IS NULL;
  ELSIF p_outcome = 'dead' THEN
    UPDATE outbox_events SET attempts = attempts + 1, last_error = p_error,
           dead_lettered_at = v_now, next_attempt_at = NULL
     WHERE id = p_id AND dispatched_at IS NULL AND dead_lettered_at IS NULL;
  ELSE
    RAISE EXCEPTION 'unknown outcome %', p_outcome;
  END IF;
END
$$;
REVOKE ALL ON FUNCTION app_outbox_resolve(uuid, text, text, timestamp) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_outbox_resolve(uuid, text, text, timestamp) TO dpdp_app;

-- ---------------------------------------------------------------------------
-- 5. Recipient address, at send time, for the current tenant only
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_notification_email(p_tenant uuid, p_user uuid)
  RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT u.email
    FROM users u
   WHERE u.id = p_user
     AND p_tenant IS NOT NULL
     AND p_tenant = app_current_tenant()
     AND (
       EXISTS (SELECT 1 FROM memberships m
                WHERE m.tenant_id = p_tenant AND m.user_id = p_user AND m.status = 'ACTIVE')
       OR EXISTS (SELECT 1 FROM support_access_grants g
                   WHERE g.tenant_id = p_tenant AND g.staff_user_id = p_user)
     )
$$;
REVOKE ALL ON FUNCTION app_notification_email(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_notification_email(uuid, uuid) TO dpdp_app;

-- ---------------------------------------------------------------------------
-- 6. Reminder discovery (ids and dates only)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_reminder_candidates(
  p_now timestamp, p_trial_window_hours integer, p_request_ttl_hours integer, p_request_window_hours integer)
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
$$;
REVOKE ALL ON FUNCTION app_reminder_candidates(timestamp, integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_reminder_candidates(timestamp, integer, integer, integer) TO dpdp_app;

-- ---------------------------------------------------------------------------
-- 7. Platform staff -> tenant outbox (four whitelisted event types)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_platform_outbox(
  p_tenant uuid, p_event_type text, p_aggregate_type text, p_aggregate_id uuid, p_version integer, p_data jsonb)
  RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_user uuid := app_current_user();
  v_id uuid := uuidv7();
BEGIN
  IF p_event_type NOT IN ('tenant.suspended', 'tenant.reactivated', 'subscription.changed',
                          'support_access.requested') THEN
    RAISE EXCEPTION 'event % may not be written by platform staff', p_event_type
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_user IS NULL OR NOT EXISTS (
       SELECT 1 FROM platform_staff s WHERE s.user_id = v_user AND s.is_active) THEN
    RAISE EXCEPTION 'active platform staff required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM tenants t WHERE t.id = p_tenant) THEN
    RAISE EXCEPTION 'unknown tenant' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_event_type = 'support_access.requested' AND NOT EXISTS (
       SELECT 1 FROM support_access_grants g
        WHERE g.id = p_aggregate_id AND g.tenant_id = p_tenant AND g.staff_user_id = v_user) THEN
    RAISE EXCEPTION 'unknown support access grant' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_data IS NULL OR jsonb_typeof(p_data) <> 'object' THEN
    RAISE EXCEPTION 'event data must be an object';
  END IF;
  INSERT INTO outbox_events (id, tenant_id, event_type, aggregate_type, aggregate_id, payload)
  VALUES (v_id, p_tenant, p_event_type, p_aggregate_type, p_aggregate_id,
          jsonb_build_object(
            'version', p_version,
            'actor', jsonb_build_object('type', 'PLATFORM_STAFF', 'id', v_user),
            'subject_ref', NULL,
            'data', p_data));
  RETURN v_id;
END
$$;
REVOKE ALL ON FUNCTION app_platform_outbox(uuid, text, text, uuid, integer, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_platform_outbox(uuid, text, text, uuid, integer, jsonb) TO dpdp_platform;

-- ---------------------------------------------------------------------------
-- 8. PR 2 follow-up: a tenant context may only start a TRIALING subscription on a trial plan.
--    RESTRICTIVE, so it is ANDed with tenant_isolation. The owner and dpdp_platform are not bound by it
--    (policies are TO dpdp_app); dpdp_platform activates paid plans through the Super Admin routes.
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS tenant_trial_only_insert ON subscriptions;
CREATE POLICY tenant_trial_only_insert ON subscriptions AS RESTRICTIVE FOR INSERT TO dpdp_app
  WITH CHECK (
    status = 'TRIALING'
    AND EXISTS (SELECT 1 FROM plans p WHERE p.id = plan_id AND p.is_trial)
  );
