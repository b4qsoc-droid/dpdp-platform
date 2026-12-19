#!/usr/bin/env bash
# THE RESTORE DRILL. Proves a backup can be restored and that the restored database still enforces
# its security model:
#   1. (ops image)     back up the live database the production way (pg_dump | age) with a throwaway key,
#                      restore it into a NEW scratch database, compare migrations, tables and row counts;
#   2. (migrate image) run `pnpm db:verify-security` (RLS, ledgers, privileges, triggers) AGAINST THE
#                      RESTORED COPY with the real runtime roles;
#   3. drop the scratch database, whatever happened.
# The live database is only read. Needs Docker. Exit 0 only if every step passed.
#
#   Local development stack (docker-compose.yml, `pnpm infra:up` + `pnpm db:deploy` first):
#       pnpm backup:restore-drill
#   Staging stack: set DRILL_PROFILE=staging (variables are read from the env file in ENV_FILE, default .env.staging)
set -euo pipefail
cd "$(dirname "$0")/../.."
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'

profile="${DRILL_PROFILE:-dev}"
read_env() { # read_env <file> <NAME>: the value of NAME in an env file (no shell evaluation)
  awk -F= -v n="$2" '$1==n {sub(/^[^=]*=/,""); print; exit}' "$1" | sed -e 's/^"//' -e 's/"$//'
}
if [ "$profile" = staging ]; then
  envfile="${ENV_FILE:-.env.staging}"
  network="${DRILL_NETWORK:-dpdp-staging_backend}"
  host=postgres; db="$(read_env "$envfile" POSTGRES_DB)"
  admin_user="$(read_env "$envfile" POSTGRES_ADMIN_USER)"; admin_pw="$(read_env "$envfile" POSTGRES_ADMIN_PASSWORD)"
  owner_user=dpdp_migrator; owner_pw="$(read_env "$envfile" DPDP_MIGRATOR_DB_PASSWORD)"
else
  envfile="${ENV_FILE:-.env}"
  network="${DRILL_NETWORK:-dpdp-platform_default}"
  host=postgres; db="$(read_env "$envfile" POSTGRES_DB)"
  # In local Docker the owner role is a superuser and also creates databases.
  admin_user="$(read_env "$envfile" POSTGRES_OWNER_USER)"; admin_pw="$(read_env "$envfile" POSTGRES_OWNER_PASSWORD)"
  owner_user="$admin_user"; owner_pw="$admin_pw"
fi
app_pw="$(read_env "$envfile" DPDP_APP_DB_PASSWORD)"
auth_pw="$(read_env "$envfile" DPDP_AUTH_DB_PASSWORD)"
platform_pw="$(read_env "$envfile" DPDP_PLATFORM_DB_PASSWORD)"
ops_image="${OPS_IMAGE:-dpdp-ops:local}"
verify_image="${MIGRATE_IMAGE:-dpdp-migrate:local}"

echo "== building the ops image"
docker build -q -f infrastructure/backup/Dockerfile -t "$ops_image" infrastructure/backup >/dev/null
# Secrets reach the containers through the environment of this process, never the command line.
export PGHOST=$host PGPORT=5432 PGDATABASE=$db PGUSER=$owner_user PGPASSWORD=$owner_pw ADMIN_PGUSER=$admin_user ADMIN_PGPASSWORD=$admin_pw

scratch=""
cleanup() {
  if [ -n "$scratch" ]; then
    docker run --rm --network "$network" -e PGHOST -e PGPORT -e PGDATABASE -e PGUSER -e PGPASSWORD -e ADMIN_PGUSER -e ADMIN_PGPASSWORD \
      "$ops_image" drop-database "$scratch" >/dev/null || echo "WARNING: could not drop $scratch: drop it by hand" >&2
  fi
}
trap cleanup EXIT

echo "== 1/3 back up, restore into a scratch database, compare"
out="$(docker run --rm --network "$network" -e PGHOST -e PGPORT -e PGDATABASE -e PGUSER -e PGPASSWORD -e ADMIN_PGUSER -e ADMIN_PGPASSWORD \
  "$ops_image" restore-drill-inner | tee /dev/stderr | sed -n 's/^SCRATCH_DB=//p' | tail -n1)"
scratch="$out"
[ -n "$scratch" ] || { echo "DRILL FAILED: no scratch database was reported" >&2; exit 1; }

echo "== 2/3 db:verify-security against the restored copy ($scratch)"
url() { printf 'postgresql://%s:%s@%s:5432/%s' "$1" "$2" "$host" "$scratch"; }
verify_log="$(mktemp)"
if docker run --rm --network "$network" \
  -e DATABASE_MIGRATION_URL="$(url "$owner_user" "$owner_pw")" \
  -e DATABASE_URL="$(url dpdp_app "$app_pw")" \
  -e DATABASE_AUTH_URL="$(url dpdp_auth "$auth_pw")" \
  -e DATABASE_PLATFORM_URL="$(url dpdp_platform "$platform_pw")" \
  --entrypoint node_modules/.bin/tsx "$verify_image" scripts/verify-security.ts > "$verify_log" 2>&1; then
  tail -n 4 "$verify_log"
  echo "== 3/3 scratch database dropped on exit"
  echo "RESTORE DRILL PASSED"
else
  cat "$verify_log" >&2
  echo "RESTORE DRILL FAILED: db:verify-security failed on the restored copy" >&2
  exit 1
fi
