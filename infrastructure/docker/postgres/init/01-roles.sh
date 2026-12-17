#!/bin/sh
# Runs once, on first start of an empty Postgres volume (local Docker only).
# Creates the runtime login roles. Privileges, RLS policies and grants are
# applied by the Prisma migrations, not here. Passwords come from .env.
set -eu

psql -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" \
  --set app_pw="$DPDP_APP_DB_PASSWORD" \
  --set auth_pw="$DPDP_AUTH_DB_PASSWORD" \
  --set platform_pw="$DPDP_PLATFORM_DB_PASSWORD" <<'EOSQL'
-- Runtime role for tenant workloads (web app + workers). Row-level security applies.
CREATE ROLE dpdp_app LOGIN PASSWORD :'app_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
-- Runtime role for the authentication library. Auth tables only.
CREATE ROLE dpdp_auth LOGIN PASSWORD :'auth_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
-- Runtime role for the Super Admin console. Platform tables and tenant lifecycle only.
CREATE ROLE dpdp_platform LOGIN PASSWORD :'platform_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;

REVOKE ALL ON DATABASE :"DBNAME" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"DBNAME" TO dpdp_app, dpdp_auth, dpdp_platform;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO dpdp_app, dpdp_auth, dpdp_platform;
EOSQL
