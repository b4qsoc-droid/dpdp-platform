#!/bin/sh
# Runs once, on first start of an EMPTY Postgres volume (staging compose only).
#
# The bootstrap superuser (POSTGRES_USER) exists only so this script can run; nothing in the stack
# connects as it afterwards. Roles, least privilege first:
#   dpdp_migrator   owns the database and the public schema. Runs `prisma migrate deploy`. NOT a
#                   superuser, cannot create roles or databases, does not bypass RLS. The web, the
#                   worker and Redis never see its password.
#   dpdp_app        tenant workload (web + worker). Row-level security applies.
#   dpdp_auth       Better Auth identity tables only.
#   dpdp_platform   Super Admin console: platform tables and tenant lifecycle only.
# Table privileges, RLS policies and grants come from the migrations (run as dpdp_migrator), not here.
set -eu

psql -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" \
  --set migrator_pw="$DPDP_MIGRATOR_DB_PASSWORD" \
  --set app_pw="$DPDP_APP_DB_PASSWORD" \
  --set auth_pw="$DPDP_AUTH_DB_PASSWORD" \
  --set platform_pw="$DPDP_PLATFORM_DB_PASSWORD" <<'EOSQL'
CREATE ROLE dpdp_migrator LOGIN PASSWORD :'migrator_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE dpdp_app      LOGIN PASSWORD :'app_pw'      NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE dpdp_auth     LOGIN PASSWORD :'auth_pw'     NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE dpdp_platform LOGIN PASSWORD :'platform_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;

ALTER DATABASE :"DBNAME" OWNER TO dpdp_migrator;
REVOKE ALL ON DATABASE :"DBNAME" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"DBNAME" TO dpdp_app, dpdp_auth, dpdp_platform;
ALTER SCHEMA public OWNER TO dpdp_migrator;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO dpdp_app, dpdp_auth, dpdp_platform;
EOSQL
