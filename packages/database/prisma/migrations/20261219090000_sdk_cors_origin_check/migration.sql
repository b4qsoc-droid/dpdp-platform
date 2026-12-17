-- Public SDK CORS preflight (D2 dependency).
--
-- A browser preflight (OPTIONS) carries no X-Site-Key, so the API cannot tell WHICH application the
-- real request will belong to. This function answers one question only: "is this hostname a VERIFIED
-- domain of some active application of an open workspace?". It returns a boolean, never a tenant, an
-- application or a count, so it cannot be used to read anything about a customer beyond whether the
-- hostname the caller itself supplied is a customer domain. The real request is then checked against
-- the application named by its site key (resolveSiteKeyContext), and only that check can add
-- Access-Control-Allow-Origin to the response.

CREATE OR REPLACE FUNCTION app_hostname_is_verified(p_hostname text)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM application_domains d
      JOIN applications a ON a.tenant_id = d.tenant_id AND a.id = d.application_id
      JOIN tenants t ON t.id = d.tenant_id
     WHERE d.hostname = lower(p_hostname)
       AND d.status = 'VERIFIED'
       AND a.status = 'ACTIVE'
       AND t.status <> 'CLOSED'
  )
$$;

REVOKE ALL ON FUNCTION app_hostname_is_verified(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_hostname_is_verified(text) TO dpdp_app;
