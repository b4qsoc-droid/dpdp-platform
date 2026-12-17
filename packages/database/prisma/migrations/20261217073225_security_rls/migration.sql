-- =============================================================================
-- 0002 security: tenant isolation (RLS), role privileges, append-only ledgers,
-- hash chains, immutability rules, integrity checks and resolver functions.
--
-- Prisma does not manage the objects in this file (policies, functions, triggers,
-- CHECK constraints). Any later migration that adds a table with tenant_id MUST end with:
--     SELECT app_apply_tenant_rls();
-- `pnpm db:verify-security` fails CI if a tenant table lacks RLS.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Roles (local Docker creates them with LOGIN; production: pre-created by ops)
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dpdp_app') THEN
    CREATE ROLE dpdp_app NOLOGIN NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dpdp_auth') THEN
    CREATE ROLE dpdp_auth NOLOGIN NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dpdp_platform') THEN
    CREATE ROLE dpdp_platform NOLOGIN NOBYPASSRLS;
  END IF;
END
$$;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO dpdp_app, dpdp_auth, dpdp_platform;

-- ---------------------------------------------------------------------------
-- 2. Request context. Set per transaction by the application:
--      SELECT set_config('app.tenant_id', '<uuid>', true);
--      SELECT set_config('app.user_id',   '<uuid>', true);
--    No context means no rows (fail closed). A malformed value raises an error.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_current_tenant() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid $$;

CREATE OR REPLACE FUNCTION app_current_user() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;

-- ---------------------------------------------------------------------------
-- 3. Generic tenant isolation for every table that has tenant_id.
--    Idempotent. Re-run at the end of any migration that adds tenant tables.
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
    ELSE
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO dpdp_app', r.relname);
    END IF;
  END LOOP;
END
$$;

SELECT app_apply_tenant_rls();

-- A user may list their own memberships across tenants (tenant switcher).
DROP POLICY IF EXISTS own_memberships ON memberships;
CREATE POLICY own_memberships ON memberships AS PERMISSIVE FOR SELECT TO dpdp_app
  USING (user_id = app_current_user());

-- ---------------------------------------------------------------------------
-- 4. tenants (the isolation root; no tenant_id column)
-- ---------------------------------------------------------------------------
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON tenants TO dpdp_app;

DROP POLICY IF EXISTS tenant_self_select ON tenants;
CREATE POLICY tenant_self_select ON tenants FOR SELECT TO dpdp_app
  USING (
    id = app_current_tenant()
    OR EXISTS (SELECT 1 FROM memberships m
                WHERE m.tenant_id = tenants.id
                  AND m.user_id = app_current_user()
                  AND m.status = 'ACTIVE')
  );
-- Provisioning: the app sets app.tenant_id to the new tenant's id inside the
-- provisioning transaction, then inserts the tenant, admin membership, subscription and controls.
DROP POLICY IF EXISTS tenant_self_insert ON tenants;
CREATE POLICY tenant_self_insert ON tenants FOR INSERT TO dpdp_app
  WITH CHECK (id = app_current_tenant());
DROP POLICY IF EXISTS tenant_self_update ON tenants;
CREATE POLICY tenant_self_update ON tenants FOR UPDATE TO dpdp_app
  USING (id = app_current_tenant()) WITH CHECK (id = app_current_tenant());

-- A tenant cannot lift its own suspension, offboarding or closure.
CREATE OR REPLACE FUNCTION app_guard_tenant_status() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  IF current_user = 'dpdp_app'
     AND NEW.status IS DISTINCT FROM OLD.status
     AND (OLD.status::text IN ('SUSPENDED', 'OFFBOARDING', 'CLOSED')
          OR NEW.status::text IN ('SUSPENDED', 'OFFBOARDING', 'CLOSED')) THEN
    RAISE EXCEPTION 'tenant status % -> % requires the platform operator', OLD.status, NEW.status
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS trg_tenants_guard_status ON tenants;
CREATE TRIGGER trg_tenants_guard_status BEFORE UPDATE ON tenants
  FOR EACH ROW EXECUTE FUNCTION app_guard_tenant_status();

-- ---------------------------------------------------------------------------
-- 5. Platform operator (dpdp_platform): tenant lifecycle, plans, catalogue.
--    No access to tenant business data (consent, requests, evidence, ...).
-- ---------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE ON tenants TO dpdp_platform;
DROP POLICY IF EXISTS platform_all ON tenants;
CREATE POLICY platform_all ON tenants FOR ALL TO dpdp_platform USING (true) WITH CHECK (true);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['subscriptions', 'entitlement_overrides', 'support_access_grants', 'invitations'] LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO dpdp_platform', t);
    EXECUTE format('DROP POLICY IF EXISTS platform_all ON %I', t);
    EXECUTE format('CREATE POLICY platform_all ON %I FOR ALL TO dpdp_platform USING (true) WITH CHECK (true)', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['usage_counters', 'tenant_profiles'] LOOP
    EXECUTE format('GRANT SELECT ON %I TO dpdp_platform', t);
    EXECUTE format('DROP POLICY IF EXISTS platform_read ON %I', t);
    EXECUTE format('CREATE POLICY platform_read ON %I FOR SELECT TO dpdp_platform USING (true)', t);
  END LOOP;
END
$$;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  plans, plan_entitlements, platform_staff,
  regulatory_frameworks, catalogue_versions, requirements, control_definitions,
  control_definition_requirements, applicability_questions, templates, template_versions
  TO dpdp_platform;
GRANT SELECT, INSERT ON agreement_documents, platform_audit_events TO dpdp_platform;

-- Health metrics without data access: counts only.
CREATE OR REPLACE FUNCTION app_platform_tenant_stats()
  RETURNS TABLE (tenant_id uuid, active_members bigint, applications bigint, last_activity_at timestamp)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT t.id,
         (SELECT count(*) FROM memberships m WHERE m.tenant_id = t.id AND m.status = 'ACTIVE'),
         (SELECT count(*) FROM applications a WHERE a.tenant_id = t.id),
         (SELECT max(e.occurred_at) FROM audit_events e WHERE e.tenant_id = t.id)
    FROM tenants t
$$;
REVOKE ALL ON FUNCTION app_platform_tenant_stats() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_platform_tenant_stats() TO dpdp_platform;

-- ---------------------------------------------------------------------------
-- 6. Identity tables
--    dpdp_auth: full access to the Better Auth tables only.
--    dpdp_app: read users who share the current tenant, plus self.
--    dpdp_platform: read users (support, staff).
--    Password hashes live in accounts, which only dpdp_auth can read.
-- ---------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON users, sessions, accounts, verifications, two_factors TO dpdp_auth;

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS auth_all ON users;
CREATE POLICY auth_all ON users FOR ALL TO dpdp_auth USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS platform_read ON users;
CREATE POLICY platform_read ON users FOR SELECT TO dpdp_platform USING (true);
DROP POLICY IF EXISTS tenant_colleagues ON users;
CREATE POLICY tenant_colleagues ON users FOR SELECT TO dpdp_app
  USING (
    id = app_current_user()
    OR EXISTS (SELECT 1 FROM memberships m
                WHERE m.user_id = users.id AND m.tenant_id = app_current_tenant())
  );
GRANT SELECT ON users TO dpdp_app, dpdp_platform;

ALTER TABLE terms_acceptances ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON terms_acceptances TO dpdp_app;
DROP POLICY IF EXISTS own_acceptances ON terms_acceptances;
CREATE POLICY own_acceptances ON terms_acceptances FOR ALL TO dpdp_app
  USING (user_id = app_current_user()) WITH CHECK (user_id = app_current_user());
GRANT SELECT ON terms_acceptances TO dpdp_platform;
DROP POLICY IF EXISTS platform_read ON terms_acceptances;
CREATE POLICY platform_read ON terms_acceptances FOR SELECT TO dpdp_platform USING (true);

-- Platform reference data readable by the tenant workload.
GRANT SELECT ON plans, plan_entitlements, agreement_documents,
  regulatory_frameworks, catalogue_versions, requirements, control_definitions,
  control_definition_requirements, applicability_questions, templates, template_versions
  TO dpdp_app;

-- ---------------------------------------------------------------------------
-- 7. Pre-authentication resolvers (SECURITY DEFINER, minimal columns).
--    Used to discover the tenant before a tenant context exists.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_resolve_site_key(p_site_key text)
  RETURNS TABLE (tenant_id uuid, application_id uuid, environment text, application_status text, tenant_status text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT a.tenant_id, a.id, a.environment::text, a.status::text, t.status::text
    FROM applications a JOIN tenants t ON t.id = a.tenant_id
   WHERE a.site_key = p_site_key
$$;

CREATE OR REPLACE FUNCTION app_resolve_api_key(p_prefix text)
  RETURNS TABLE (tenant_id uuid, api_key_id uuid, application_id uuid, secret_hash text,
                 scopes text[], expires_at timestamp, revoked_at timestamp, tenant_status text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT k.tenant_id, k.id, k.application_id, k.secret_hash, k.scopes, k.expires_at, k.revoked_at, t.status::text
    FROM api_keys k JOIN tenants t ON t.id = k.tenant_id
   WHERE k.prefix = p_prefix
$$;

CREATE OR REPLACE FUNCTION app_resolve_privacy_centre(p_slug text)
  RETURNS TABLE (tenant_id uuid, privacy_centre_id uuid, is_published boolean, tenant_status text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT p.tenant_id, p.id, p.is_published, t.status::text
    FROM privacy_centres p JOIN tenants t ON t.id = p.tenant_id
   WHERE p.slug = p_slug
$$;

CREATE OR REPLACE FUNCTION app_resolve_invitation(p_token_hash text)
  RETURNS TABLE (tenant_id uuid, invitation_id uuid, email text, role text, status text, expires_at timestamp)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT i.tenant_id, i.id, i.email, i.role::text, i.status::text, i.expires_at
    FROM invitations i
   WHERE i.token_hash = p_token_hash
$$;

REVOKE ALL ON FUNCTION app_resolve_site_key(text), app_resolve_api_key(text),
  app_resolve_privacy_centre(text), app_resolve_invitation(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_resolve_site_key(text), app_resolve_api_key(text),
  app_resolve_privacy_centre(text), app_resolve_invitation(text) TO dpdp_app;

-- ---------------------------------------------------------------------------
-- 8. Append-only ledgers. Privileges already deny UPDATE/DELETE to dpdp_app.
--    These triggers also block the owner, unless a reviewed erasure function
--    sets app.ledger_erasure = 'on' for its own transaction (DELETE only).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_forbid_ledger_mutation() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.ledger_erasure', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% is append-only (% blocked)', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'audit_events', 'consent_events', 'platform_audit_events', 'privacy_request_events',
    'grievance_events', 'control_status_events', 'ledger_checkpoints'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_append_only ON %I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_append_only BEFORE UPDATE OR DELETE ON %I '
                   'FOR EACH ROW EXECUTE FUNCTION app_forbid_ledger_mutation()', t, t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_no_truncate ON %I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_no_truncate BEFORE TRUNCATE ON %I '
                   'FOR EACH STATEMENT EXECUTE FUNCTION app_forbid_ledger_mutation()', t, t);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- 9. Hash chains (tamper evidence). Canonical text -> SHA-256 hex.
--    Each hash function is used by the trigger AND by the verifier, so the two
--    always agree.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_ts(ts timestamp) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT to_char(ts, 'YYYY-MM-DD"T"HH24:MI:SS.US') $$;

CREATE OR REPLACE FUNCTION app_audit_event_hash(e audit_events) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT encode(sha256(convert_to(concat_ws('|',
    e.prev_hash, e.seq::text, e.tenant_id::text, e.id::text, e.actor_type::text,
    coalesce(e.actor_id::text, ''), e.action, coalesce(e.target_type, ''),
    coalesce(e.target_id::text, ''), coalesce(e.request_id, ''), coalesce(e.ip_hash, ''),
    coalesce(e.user_agent_hash, ''), e.metadata::text, app_ts(e.occurred_at)
  ), 'UTF8')), 'hex')
$$;

CREATE OR REPLACE FUNCTION app_audit_events_chain() RETURNS trigger
  LANGUAGE plpgsql
AS $$
DECLARE
  last_seq bigint;
  last_hash text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('audit:' || NEW.tenant_id::text, 0));
  SELECT seq, hash INTO last_seq, last_hash
    FROM audit_events WHERE tenant_id = NEW.tenant_id ORDER BY seq DESC LIMIT 1;
  NEW.seq := coalesce(last_seq, 0) + 1;
  NEW.prev_hash := coalesce(last_hash, repeat('0', 64));
  NEW.hash := app_audit_event_hash(NEW);
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS trg_audit_events_chain ON audit_events;
CREATE TRIGGER trg_audit_events_chain BEFORE INSERT ON audit_events
  FOR EACH ROW EXECUTE FUNCTION app_audit_events_chain();

CREATE OR REPLACE FUNCTION app_platform_audit_event_hash(e platform_audit_events) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT encode(sha256(convert_to(concat_ws('|',
    e.prev_hash, e.seq::text, e.id::text, e.actor_type::text, coalesce(e.actor_id::text, ''),
    e.action, coalesce(e.target_type, ''), coalesce(e.target_id, ''),
    coalesce(e.tenant_ref::text, ''), coalesce(e.request_id, ''), coalesce(e.ip_hash, ''),
    e.metadata::text, app_ts(e.occurred_at)
  ), 'UTF8')), 'hex')
$$;

CREATE OR REPLACE FUNCTION app_platform_audit_events_chain() RETURNS trigger
  LANGUAGE plpgsql
AS $$
DECLARE
  last_seq bigint;
  last_hash text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('platform_audit', 0));
  SELECT seq, hash INTO last_seq, last_hash
    FROM platform_audit_events ORDER BY seq DESC LIMIT 1;
  NEW.seq := coalesce(last_seq, 0) + 1;
  NEW.prev_hash := coalesce(last_hash, repeat('0', 64));
  NEW.hash := app_platform_audit_event_hash(NEW);
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS trg_platform_audit_events_chain ON platform_audit_events;
CREATE TRIGGER trg_platform_audit_events_chain BEFORE INSERT ON platform_audit_events
  FOR EACH ROW EXECUTE FUNCTION app_platform_audit_events_chain();

CREATE OR REPLACE FUNCTION app_consent_event_hash(e consent_events) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT encode(sha256(convert_to(concat_ws('|',
    e.prev_hash, e.seq::text, e.tenant_id::text, e.id::text, e.subject_id::text,
    e.purpose_id::text, e.purpose_version_id::text, coalesce(e.notice_version_id::text, ''),
    coalesce(e.application_id::text, ''), coalesce(e.receipt_id::text, ''),
    coalesce(e.import_batch_id::text, ''), e.decision::text, e.source::text,
    e.actor_type::text, coalesce(e.actor_id::text, ''), app_ts(e.occurred_at),
    app_ts(e.recorded_at), e.idempotency_key, coalesce(e.ip_hash, ''),
    coalesce(e.user_agent_hash, '')
  ), 'UTF8')), 'hex')
$$;

-- Chain per (tenant, subject) so erasing one subject never breaks another subject's chain.
CREATE OR REPLACE FUNCTION app_consent_events_chain() RETURNS trigger
  LANGUAGE plpgsql
AS $$
DECLARE
  last_seq bigint;
  last_hash text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('consent:' || NEW.tenant_id::text || ':' || NEW.subject_id::text, 0));
  SELECT seq, hash INTO last_seq, last_hash
    FROM consent_events
   WHERE tenant_id = NEW.tenant_id AND subject_id = NEW.subject_id
   ORDER BY seq DESC LIMIT 1;
  NEW.recorded_at := date_trunc('milliseconds', clock_timestamp() AT TIME ZONE 'UTC');
  NEW.seq := coalesce(last_seq, 0) + 1;
  NEW.prev_hash := coalesce(last_hash, repeat('0', 64));
  NEW.hash := app_consent_event_hash(NEW);
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS trg_consent_events_chain ON consent_events;
CREATE TRIGGER trg_consent_events_chain BEFORE INSERT ON consent_events
  FOR EACH ROW EXECUTE FUNCTION app_consent_events_chain();

-- Current consent state is derived in the same transaction as the event.
CREATE OR REPLACE FUNCTION app_consent_state_sync() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  INSERT INTO consent_states (id, tenant_id, subject_id, purpose_id, decision, last_event_id, decided_at, updated_at)
  VALUES (gen_random_uuid(), NEW.tenant_id, NEW.subject_id, NEW.purpose_id, NEW.decision, NEW.id,
          NEW.recorded_at, date_trunc('milliseconds', clock_timestamp() AT TIME ZONE 'UTC'))
  ON CONFLICT (tenant_id, subject_id, purpose_id) DO UPDATE
     SET decision = EXCLUDED.decision,
         last_event_id = EXCLUDED.last_event_id,
         decided_at = EXCLUDED.decided_at,
         updated_at = EXCLUDED.updated_at;
  RETURN NULL;
END
$$;
DROP TRIGGER IF EXISTS trg_consent_events_state ON consent_events;
CREATE TRIGGER trg_consent_events_state AFTER INSERT ON consent_events
  FOR EACH ROW EXECUTE FUNCTION app_consent_state_sync();

-- Verifiers run as the caller (RLS applies), so a tenant can only verify its own ledger.
CREATE OR REPLACE FUNCTION app_verify_audit_chain(p_tenant uuid)
  RETURNS TABLE (ok boolean, checked bigint, first_bad_seq bigint)
  LANGUAGE sql STABLE
AS $$
  WITH ordered AS (
    SELECT e AS rec, e.seq, e.hash, e.prev_hash,
           lag(e.hash) OVER (ORDER BY e.seq) AS expected_prev,
           lag(e.seq) OVER (ORDER BY e.seq) AS prev_seq
      FROM audit_events e WHERE e.tenant_id = p_tenant
  ), bad AS (
    SELECT seq FROM ordered
     WHERE hash <> app_audit_event_hash(rec)
        OR prev_hash <> coalesce(expected_prev, repeat('0', 64))
        OR seq <> coalesce(prev_seq, 0) + 1
  )
  SELECT (SELECT count(*) FROM bad) = 0, (SELECT count(*) FROM ordered), (SELECT min(seq) FROM bad)
$$;

CREATE OR REPLACE FUNCTION app_verify_consent_chain(p_tenant uuid, p_subject uuid)
  RETURNS TABLE (ok boolean, checked bigint, first_bad_seq bigint)
  LANGUAGE sql STABLE
AS $$
  WITH ordered AS (
    SELECT e AS rec, e.seq, e.hash, e.prev_hash,
           lag(e.hash) OVER (ORDER BY e.seq) AS expected_prev,
           lag(e.seq) OVER (ORDER BY e.seq) AS prev_seq
      FROM consent_events e WHERE e.tenant_id = p_tenant AND e.subject_id = p_subject
  ), bad AS (
    SELECT seq FROM ordered
     WHERE hash <> app_consent_event_hash(rec)
        OR prev_hash <> coalesce(expected_prev, repeat('0', 64))
        OR seq <> coalesce(prev_seq, 0) + 1
  )
  SELECT (SELECT count(*) FROM bad) = 0, (SELECT count(*) FROM ordered), (SELECT min(seq) FROM bad)
$$;

GRANT EXECUTE ON FUNCTION app_verify_audit_chain(uuid), app_verify_consent_chain(uuid, uuid) TO dpdp_app;

-- ---------------------------------------------------------------------------
-- 10. Immutability of approved/published versions
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_guard_notice_version() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status::text <> 'DRAFT' THEN
      RAISE EXCEPTION 'notice version % is % and cannot be deleted', OLD.id, OLD.status
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status::text IN ('PUBLISHED', 'SUPERSEDED') THEN
    IF OLD.status::text = 'PUBLISHED' AND NEW.status::text = 'SUPERSEDED'
       AND (to_jsonb(NEW) - 'status' - 'superseded_at' - 'updated_at')
         = (to_jsonb(OLD) - 'status' - 'superseded_at' - 'updated_at') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'notice version % is % and immutable', OLD.id, OLD.status
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status::text = 'APPROVED'
     AND (NEW.content, NEW.content_hash, NEW.title, NEW.locale, NEW.version)
         IS DISTINCT FROM (OLD.content, OLD.content_hash, OLD.title, OLD.locale, OLD.version) THEN
    RAISE EXCEPTION 'approved notice version % content cannot change; create a new version', OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS trg_notice_versions_guard ON notice_versions;
CREATE TRIGGER trg_notice_versions_guard BEFORE UPDATE OR DELETE ON notice_versions
  FOR EACH ROW EXECUTE FUNCTION app_guard_notice_version();

-- At most one PUBLISHED version per notice + locale.
CREATE OR REPLACE FUNCTION app_guard_single_published_notice() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status::text = 'PUBLISHED' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('notice:' || NEW.notice_id::text || ':' || NEW.locale, 0));
    IF EXISTS (SELECT 1 FROM notice_versions v
                WHERE v.tenant_id = NEW.tenant_id AND v.notice_id = NEW.notice_id
                  AND v.locale = NEW.locale AND v.status = 'PUBLISHED' AND v.id <> NEW.id) THEN
      RAISE EXCEPTION 'notice % already has a published % version; supersede it first', NEW.notice_id, NEW.locale
        USING ERRCODE = 'unique_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS trg_notice_versions_single_published ON notice_versions;
CREATE TRIGGER trg_notice_versions_single_published BEFORE INSERT OR UPDATE ON notice_versions
  FOR EACH ROW EXECUTE FUNCTION app_guard_single_published_notice();

-- purpose_versions / template_versions: APPROVED rows can only be retired; RETIRED rows are frozen.
CREATE OR REPLACE FUNCTION app_guard_approved_version() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status::text NOT IN ('DRAFT', 'PENDING_APPROVAL') THEN
      RAISE EXCEPTION '% row % is % and cannot be deleted', TG_TABLE_NAME, OLD.id, OLD.status
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status::text = 'RETIRED' THEN
    RAISE EXCEPTION '% row % is RETIRED and immutable', TG_TABLE_NAME, OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status::text = 'APPROVED' AND NOT (
       NEW.status::text = 'RETIRED'
       AND (to_jsonb(NEW) - 'status' - 'updated_at') = (to_jsonb(OLD) - 'status' - 'updated_at')) THEN
    RAISE EXCEPTION '% row % is APPROVED and immutable (only retirement allowed)', TG_TABLE_NAME, OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS trg_purpose_versions_guard ON purpose_versions;
CREATE TRIGGER trg_purpose_versions_guard BEFORE UPDATE OR DELETE ON purpose_versions
  FOR EACH ROW EXECUTE FUNCTION app_guard_approved_version();
DROP TRIGGER IF EXISTS trg_template_versions_guard ON template_versions;
CREATE TRIGGER trg_template_versions_guard BEFORE UPDATE OR DELETE ON template_versions
  FOR EACH ROW EXECUTE FUNCTION app_guard_approved_version();

CREATE OR REPLACE FUNCTION app_guard_document_version() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.approved_at IS NOT NULL THEN
    RAISE EXCEPTION 'document version % is approved and immutable; create a new version', OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS trg_document_versions_guard ON document_versions;
CREATE TRIGGER trg_document_versions_guard BEFORE UPDATE OR DELETE ON document_versions
  FOR EACH ROW EXECUTE FUNCTION app_guard_document_version();

CREATE OR REPLACE FUNCTION app_guard_immutable_row() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '% is immutable once created', TG_TABLE_NAME
    USING ERRCODE = 'integrity_constraint_violation';
END
$$;
DROP TRIGGER IF EXISTS trg_agreement_documents_guard ON agreement_documents;
CREATE TRIGGER trg_agreement_documents_guard BEFORE UPDATE OR DELETE ON agreement_documents
  FOR EACH ROW EXECUTE FUNCTION app_guard_immutable_row();

-- Evidence provenance fields never change after submission.
CREATE OR REPLACE FUNCTION app_guard_evidence() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  IF (NEW.sha256, NEW.file_object_id, NEW.evidence_type, NEW.collected_at, NEW.submitted_by_id,
      NEW.submitted_at, NEW.source, NEW.url, NEW.tenant_id)
     IS DISTINCT FROM
     (OLD.sha256, OLD.file_object_id, OLD.evidence_type, OLD.collected_at, OLD.submitted_by_id,
      OLD.submitted_at, OLD.source, OLD.url, OLD.tenant_id) THEN
    RAISE EXCEPTION 'evidence % provenance is immutable; submit new evidence instead', OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS trg_evidence_guard ON evidence;
CREATE TRIGGER trg_evidence_guard BEFORE UPDATE ON evidence
  FOR EACH ROW EXECUTE FUNCTION app_guard_evidence();

-- Segregation of duties: the reviewer cannot be the submitter.
CREATE OR REPLACE FUNCTION app_guard_evidence_review() RETURNS trigger
  LANGUAGE plpgsql
AS $$
DECLARE submitter uuid;
BEGIN
  SELECT submitted_by_id INTO submitter FROM evidence
   WHERE tenant_id = NEW.tenant_id AND id = NEW.evidence_id;
  IF submitter = NEW.reviewer_user_id THEN
    RAISE EXCEPTION 'evidence reviewer must differ from the submitter'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS trg_evidence_reviews_sod ON evidence_reviews;
CREATE TRIGGER trg_evidence_reviews_sod BEFORE INSERT OR UPDATE ON evidence_reviews
  FOR EACH ROW EXECUTE FUNCTION app_guard_evidence_review();

-- Catalogue content is frozen once its version leaves DRAFT.
CREATE OR REPLACE FUNCTION app_guard_catalogue_content() RETURNS trigger
  LANGUAGE plpgsql
AS $$
DECLARE
  v_id uuid;
  v_status text;
BEGIN
  IF TG_TABLE_NAME = 'control_definition_requirements' THEN
    SELECT d.catalogue_version_id INTO v_id FROM control_definitions d
     WHERE d.id = (CASE WHEN TG_OP = 'DELETE' THEN OLD.control_definition_id ELSE NEW.control_definition_id END);
  ELSIF TG_OP = 'DELETE' THEN
    v_id := OLD.catalogue_version_id;
  ELSE
    v_id := NEW.catalogue_version_id;
  END IF;
  SELECT status::text INTO v_status FROM catalogue_versions WHERE id = v_id;
  IF v_status IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'catalogue version % is % and its content is frozen', v_id, v_status
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['requirements', 'control_definitions', 'applicability_questions', 'control_definition_requirements'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_catalogue_frozen ON %I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_catalogue_frozen BEFORE INSERT OR UPDATE OR DELETE ON %I '
                   'FOR EACH ROW EXECUTE FUNCTION app_guard_catalogue_content()', t, t);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- 11. Integrity CHECK constraints (business invariants from the blueprint)
-- ---------------------------------------------------------------------------
ALTER TABLE tenant_profiles ADD CONSTRAINT ck_grievance_sla_max_90
  CHECK (grievance_sla_days BETWEEN 1 AND 90);

ALTER TABLE application_domains ADD CONSTRAINT ck_hostname_lowercase
  CHECK (hostname = lower(hostname) AND hostname !~ '[/:[:space:]]');

ALTER TABLE api_keys ADD CONSTRAINT ck_api_key_has_scope
  CHECK (cardinality(scopes) >= 1);

ALTER TABLE purpose_versions ADD CONSTRAINT ck_purpose_legitimate_use_clause
  CHECK (lawful_ground <> 'LEGITIMATE_USE' OR (legitimate_use_clause IS NOT NULL AND ground_rationale IS NOT NULL));
ALTER TABLE purpose_versions ADD CONSTRAINT ck_purpose_approval
  CHECK (status NOT IN ('APPROVED', 'RETIRED') OR (approved_by_id IS NOT NULL AND approved_at IS NOT NULL));

ALTER TABLE processing_activities ADD CONSTRAINT ck_ropa_legitimate_use_clause
  CHECK (lawful_ground <> 'LEGITIMATE_USE' OR legitimate_use_clause IS NOT NULL);

ALTER TABLE notice_versions ADD CONSTRAINT ck_notice_hash_when_approved
  CHECK (status = 'DRAFT' OR (content_hash IS NOT NULL AND approved_by_id IS NOT NULL AND approved_at IS NOT NULL));
ALTER TABLE notice_versions ADD CONSTRAINT ck_notice_published_at
  CHECK (status NOT IN ('PUBLISHED', 'SUPERSEDED') OR published_at IS NOT NULL);

ALTER TABLE consent_events ADD CONSTRAINT ck_consent_import_provenance
  CHECK (source <> 'LEGACY_IMPORT' OR import_batch_id IS NOT NULL);

ALTER TABLE cookie_categories ADD CONSTRAINT ck_cookie_category_purpose
  CHECK (is_essential OR purpose_id IS NOT NULL);

ALTER TABLE privacy_requests ADD CONSTRAINT ck_refusal_reason
  CHECK (status <> 'REFUSED' OR refusal_reason IS NOT NULL);

ALTER TABLE deletion_tasks ADD CONSTRAINT ck_deletion_approved
  CHECK (status NOT IN ('APPROVED', 'IN_PROGRESS', 'COMPLETED') OR (approved_by_id IS NOT NULL AND approved_at IS NOT NULL));
ALTER TABLE deletion_tasks ADD CONSTRAINT ck_deletion_completed
  CHECK (status <> 'COMPLETED' OR (executed_by_id IS NOT NULL AND executed_at IS NOT NULL));
ALTER TABLE deletion_tasks ADD CONSTRAINT ck_deletion_blocked_has_hold
  CHECK (status <> 'BLOCKED_BY_HOLD' OR blocked_by_hold_id IS NOT NULL);

ALTER TABLE risks ADD CONSTRAINT ck_risk_scale
  CHECK (likelihood BETWEEN 1 AND 5 AND impact BETWEEN 1 AND 5 AND inherent_score = likelihood * impact);
ALTER TABLE risks ADD CONSTRAINT ck_risk_residual_scale
  CHECK ((residual_likelihood IS NULL AND residual_impact IS NULL AND residual_score IS NULL)
      OR (residual_likelihood BETWEEN 1 AND 5 AND residual_impact BETWEEN 1 AND 5
          AND residual_score = residual_likelihood * residual_impact));

-- Rule 7: detailed report within 72 hours of awareness unless the Board extends the period.
ALTER TABLE incidents ADD CONSTRAINT ck_incident_report_deadline
  CHECK (detailed_report_due_at <= aware_at + interval '72 hours');
ALTER TABLE incidents ADD CONSTRAINT ck_incident_extension_pair
  CHECK ((board_extension_until IS NULL) = (board_extension_reference IS NULL));

-- A drafted notification is not a submission: SENT requires delivery proof.
ALTER TABLE incident_notifications ADD CONSTRAINT ck_notification_sent_proof
  CHECK (status <> 'SENT' OR (sent_at IS NOT NULL AND (delivery_reference IS NOT NULL OR delivery_evidence_id IS NOT NULL)));

ALTER TABLE controls ADD CONSTRAINT ck_control_na_approval
  CHECK (applicability <> 'NOT_APPLICABLE_APPROVED' OR (na_rationale IS NOT NULL AND na_approved_by_id IS NOT NULL AND na_approved_at IS NOT NULL));
ALTER TABLE controls ADD CONSTRAINT ck_control_verified_at
  CHECK (status <> 'VERIFIED' OR verified_at IS NOT NULL);

ALTER TABLE evidence ADD CONSTRAINT ck_evidence_has_source
  CHECK (file_object_id IS NOT NULL OR url IS NOT NULL OR evidence_type IN ('SYSTEM_RECORD', 'ATTESTATION'));

ALTER TABLE evidence_links ADD CONSTRAINT ck_evidence_link_single_target
  CHECK (num_nonnulls(control_id, task_id, finding_id) = 1);

ALTER TABLE file_objects ADD CONSTRAINT ck_object_key_tenant_prefix
  CHECK (object_key LIKE 't/' || tenant_id::text || '/%');
ALTER TABLE file_objects ADD CONSTRAINT ck_file_size_positive
  CHECK (size_bytes > 0);

ALTER TABLE memberships ADD CONSTRAINT ck_membership_revoked_at
  CHECK (status <> 'REVOKED' OR revoked_at IS NOT NULL);

ALTER TABLE support_access_grants ADD CONSTRAINT ck_support_grant_window
  CHECK (status <> 'APPROVED' OR (decided_by_id IS NOT NULL AND starts_at IS NOT NULL AND expires_at IS NOT NULL AND expires_at > starts_at));

ALTER TABLE readiness_results ADD CONSTRAINT ck_readiness_blocked_by_open_mandatory
  CHECK (NOT ready_for_final_assessment OR open_mandatory_count = 0);
ALTER TABLE readiness_results ADD CONSTRAINT ck_readiness_score_range
  CHECK (score_percent BETWEEN 0 AND 100);

ALTER TABLE webhook_endpoints ADD CONSTRAINT ck_webhook_event_types
  CHECK (cardinality(event_types) >= 1);
