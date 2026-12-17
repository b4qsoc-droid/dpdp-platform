-- =============================================================================
-- 0005: user-scope policies apply only when NO tenant context is set.
--
-- 0002 let a user see their own memberships (all tenants) and the tenants they are
-- an ACTIVE member of. Those permissive policies were OR'ed with tenant_isolation even
-- inside withTenant(), so a user working in tenant A also saw their own membership row
-- and tenant row for tenant B. Not another tenant's data, but it breaks the invariant
-- "inside a tenant context, only that tenant's rows are visible".
-- They now apply only in a user-only context (withUser: app.tenant_id empty).
-- =============================================================================

DROP POLICY IF EXISTS own_memberships ON memberships;
CREATE POLICY own_memberships ON memberships AS PERMISSIVE FOR SELECT TO dpdp_app
  USING (app_current_tenant() IS NULL AND user_id = app_current_user());

DROP POLICY IF EXISTS tenant_self_select ON tenants;
CREATE POLICY tenant_self_select ON tenants FOR SELECT TO dpdp_app
  USING (
    id = app_current_tenant()
    OR (app_current_tenant() IS NULL
        AND EXISTS (SELECT 1 FROM memberships m
                     WHERE m.tenant_id = tenants.id
                       AND m.user_id = app_current_user()
                       AND m.status = 'ACTIVE'))
  );
