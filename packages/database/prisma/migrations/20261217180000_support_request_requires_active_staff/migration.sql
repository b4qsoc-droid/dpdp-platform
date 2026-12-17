-- Follow-up to 20261217170000_entitlements_super_admin (kept separate: that migration is already applied).
--
-- Why: the `platform_request` INSERT policy on support_access_grants only checked
-- staff_user_id = app_current_user(). Any user id could therefore be placed in the platform
-- transaction and insert a request, even a user who is not (or is no longer) active platform staff.
-- The route layer already refuses such callers; this makes the database refuse them too.

CREATE OR REPLACE FUNCTION app_is_active_platform_staff() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM platform_staff s WHERE s.user_id = app_current_user() AND s.is_active
  )
$$;
REVOKE ALL ON FUNCTION app_is_active_platform_staff() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_is_active_platform_staff() TO dpdp_platform;

DROP POLICY IF EXISTS platform_request ON support_access_grants;
CREATE POLICY platform_request ON support_access_grants FOR INSERT TO dpdp_platform
  WITH CHECK (
    status = 'REQUESTED' AND allow_write = false
    AND decided_by_id IS NULL AND decided_at IS NULL
    AND starts_at IS NULL AND expires_at IS NULL AND revoked_at IS NULL
    AND staff_user_id = app_current_user()
    AND app_is_active_platform_staff()
  );
