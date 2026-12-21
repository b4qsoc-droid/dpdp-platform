-- D3 governance jobs in apps/worker: cross-tenant discovery (D1 review required).
--
-- The nightly governance jobs and the governance reminder scan have to find tenants and due items
-- before a tenant context exists, exactly like app_reminder_candidates() for D1's reminders. Both
-- functions follow that pattern: SECURITY DEFINER, fixed search_path, EXECUTE granted to dpdp_app
-- only, and they return ids, enum-like kinds and timestamps. They never return a title, a name, a
-- note or any other column from the tenant's data.
--
--  1. app_active_tenant_ids(): tenants a nightly job may run in.
--  2. app_governance_reminder_candidates(): open D3 items that are due (or about to be).
--
-- No table changes. Nothing here writes.

-- ---------------------------------------------------------------------------
-- 1. Tenants a scheduled job runs in
-- ---------------------------------------------------------------------------
-- PENDING_VERIFICATION has nothing to process yet; SUSPENDED and CLOSED refuse writes (the status
-- guard trigger and withTenantJob), so a job there could only fail.
CREATE OR REPLACE FUNCTION app_active_tenant_ids()
  RETURNS TABLE (tenant_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT t.id
    FROM tenants t
   WHERE t.status IN ('PROVISIONED', 'CONFIGURING', 'ACTIVE', 'OFFBOARDING')
   ORDER BY t.id
$$;
REVOKE ALL ON FUNCTION app_active_tenant_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_active_tenant_ids() TO dpdp_app;

-- ---------------------------------------------------------------------------
-- 2. Governance reminder candidates
-- ---------------------------------------------------------------------------
-- kind                        item_id        due_at       rule
-- breach_initial_notice       incident id    task due     the immediate-notice task is still open
-- breach_report_due_24h       incident id    task due     detailed-report task open, due in 6-24 h
-- breach_report_due_6h        incident id    task due     detailed-report task open, due in 0-6 h
-- retention_review_due        rule id        task due     a retention review task is open and due
-- vendor_review_due           vendor id      task due     a vendor review task is open and due
-- finding_remediation_overdue finding id     finding due  an OPEN/REMEDIATION finding is past due
--
-- The two breach task titles are the constants INCIDENT_TASKS.immediate and INCIDENT_TASKS.report in
-- packages/governance/src/breach/service.ts. apps/worker has a test that creates an incident through
-- the service and expects both kinds, so a change to either side is caught.
CREATE OR REPLACE FUNCTION app_governance_reminder_candidates(p_now timestamp)
  RETURNS TABLE (tenant_id uuid, kind text, item_id uuid, due_at timestamp)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  WITH live AS (
    SELECT t.id FROM tenants t WHERE t.status IN ('PROVISIONED', 'CONFIGURING', 'ACTIVE', 'OFFBOARDING')
  ), open_task AS (
    SELECT k.tenant_id, k.source_type, k.source_id, k.title, k.due_at
      FROM tasks k JOIN live ON live.id = k.tenant_id
     WHERE k.status IN ('OPEN', 'IN_PROGRESS', 'BLOCKED')
       AND k.source_id IS NOT NULL
       AND k.due_at IS NOT NULL
  )
  SELECT o.tenant_id, 'breach_initial_notice'::text, o.source_id, o.due_at
    FROM open_task o
   WHERE o.source_type = 'incident'
     AND o.title = 'Send the immediate breach notice and record delivery proof'
     AND o.due_at <= p_now
  UNION ALL
  SELECT o.tenant_id,
         CASE WHEN o.due_at <= p_now + interval '6 hours'
              THEN 'breach_report_due_6h' ELSE 'breach_report_due_24h' END,
         o.source_id, o.due_at
    FROM open_task o
   WHERE o.source_type = 'incident'
     AND o.title = 'Send the detailed breach report and record delivery proof'
     AND o.due_at > p_now
     AND o.due_at <= p_now + interval '24 hours'
  UNION ALL
  SELECT o.tenant_id, 'retention_review_due'::text, o.source_id, o.due_at
    FROM open_task o
   WHERE o.source_type = 'retention_rule' AND o.due_at <= p_now
  UNION ALL
  SELECT o.tenant_id, 'vendor_review_due'::text, o.source_id, o.due_at
    FROM open_task o
   WHERE o.source_type = 'vendor' AND o.due_at <= p_now
  UNION ALL
  SELECT f.tenant_id, 'finding_remediation_overdue'::text, f.id, f.due_at
    FROM findings f JOIN live ON live.id = f.tenant_id
   WHERE f.status IN ('OPEN', 'REMEDIATION')
     AND f.due_at IS NOT NULL
     AND f.due_at < p_now
$$;
REVOKE ALL ON FUNCTION app_governance_reminder_candidates(timestamp) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_governance_reminder_candidates(timestamp) TO dpdp_app;
