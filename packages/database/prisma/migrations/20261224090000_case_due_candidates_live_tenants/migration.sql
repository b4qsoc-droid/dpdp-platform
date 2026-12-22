-- app_case_due_candidates() (M15/M16 reminders) excluded only CLOSED tenants. The other cross-tenant
-- discovery functions (app_active_tenant_ids, app_governance_reminder_candidates) list live tenants
-- only, because a SUSPENDED or PENDING_VERIFICATION tenant refuses writes (status guard trigger,
-- withTenantJob), so a reminder job there could only fail. Same list here.
-- Same signature, SECURITY DEFINER, pinned search_path, ids/kinds/timestamps only; grants re-stated.

CREATE OR REPLACE FUNCTION app_case_due_candidates(p_now timestamp, p_window_days integer)
  RETURNS TABLE (tenant_id uuid, kind text, item_id uuid, due_at timestamp)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT g.tenant_id, 'grievance'::text, g.id, g.due_at
    FROM grievances g JOIN tenants t ON t.id = g.tenant_id
   WHERE g.status NOT IN ('RESOLVED', 'CLOSED')
     AND g.due_at <= p_now + make_interval(days => p_window_days)
     AND NOT (g.is_escalated AND g.due_at <= p_now)
     AND t.status IN ('PROVISIONED', 'CONFIGURING', 'ACTIVE', 'OFFBOARDING')
  UNION ALL
  SELECT r.tenant_id, 'privacy_request'::text, r.id, r.due_at
    FROM privacy_requests r JOIN tenants t ON t.id = r.tenant_id
   WHERE r.due_at IS NOT NULL
     AND r.status NOT IN ('RESPONDED', 'CLOSED')
     AND r.due_at <= p_now + make_interval(days => p_window_days)
     AND NOT (r.is_escalated AND r.due_at <= p_now)
     AND t.status IN ('PROVISIONED', 'CONFIGURING', 'ACTIVE', 'OFFBOARDING')
$$;
REVOKE ALL ON FUNCTION app_case_due_candidates(timestamp, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_case_due_candidates(timestamp, integer) TO dpdp_app;
