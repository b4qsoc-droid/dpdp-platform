-- M15 / M16 (D2): schema support for rights requests and grievances. Proposed by D2, needs D1 review.
--
--  1. tenant_profiles.rights_response_days: NULLABLE, NO DEFAULT. The response period for rights
--     requests is set by the GRC owner; engineers must not invent one. NULL means "SLA not configured"
--     and a request then has no due_at.
--  2. portal_verifications.email_enc: the verified address, encrypted by the application, kept only for
--     purposes that need to answer the person (privacy request, grievance). Read back by the session's
--     verification id; never copied into the portal cookie.
--  3. One ACTIVE nomination per Data Principal (S14), enforced by a partial unique index so two
--     concurrent requests cannot both succeed. Prisma cannot express a partial index in the schema.
--  4. app_case_due_candidates(): cross-tenant discovery for the hourly reminder/escalation job. Ids,
--     kinds and due dates only (same pattern as app_reminder_candidates). EXECUTE for dpdp_app only.

ALTER TABLE "tenant_profiles" ADD COLUMN "rights_response_days" INTEGER;
ALTER TABLE "tenant_profiles" ADD CONSTRAINT ck_tenant_rights_response_days
  CHECK (rights_response_days IS NULL OR rights_response_days > 0);

ALTER TABLE "portal_verifications" ADD COLUMN "email_enc" BYTEA;

CREATE UNIQUE INDEX uq_nominations_one_active_per_subject
  ON "nominations" ("tenant_id", "subject_id") WHERE status = 'ACTIVE';

CREATE OR REPLACE FUNCTION app_case_due_candidates(p_now timestamp, p_window_days integer)
  RETURNS TABLE (tenant_id uuid, kind text, item_id uuid, due_at timestamp)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT g.tenant_id, 'grievance'::text, g.id, g.due_at
    FROM grievances g JOIN tenants t ON t.id = g.tenant_id
   WHERE g.status NOT IN ('RESOLVED', 'CLOSED')
     AND g.due_at <= p_now + make_interval(days => p_window_days)
     AND NOT (g.is_escalated AND g.due_at <= p_now)
     AND t.status <> 'CLOSED'
  UNION ALL
  SELECT r.tenant_id, 'privacy_request'::text, r.id, r.due_at
    FROM privacy_requests r JOIN tenants t ON t.id = r.tenant_id
   WHERE r.due_at IS NOT NULL
     AND r.status NOT IN ('RESPONDED', 'CLOSED')
     AND r.due_at <= p_now + make_interval(days => p_window_days)
     AND NOT (r.is_escalated AND r.due_at <= p_now)
     AND t.status <> 'CLOSED'
$$;
REVOKE ALL ON FUNCTION app_case_due_candidates(timestamp, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_case_due_candidates(timestamp, integer) TO dpdp_app;

SELECT app_apply_tenant_rls();
