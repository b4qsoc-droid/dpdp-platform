#!/usr/bin/env bash
# Writes a complete staging env file with RANDOM secrets, for a local or throwaway staging stack.
#   infrastructure/staging/generate-env.sh [output-file]      (default: .env.staging in the current directory)
# Refuses to overwrite an existing file. Needs openssl. For a real staging environment, put these
# values in your secret manager instead and treat the generated file as a template.
set -euo pipefail
out="${1:-.env.staging}"
[ -e "$out" ] && { echo "refusing to overwrite $out" >&2; exit 1; }
here="$(cd "$(dirname "$0")" && pwd)"
hex() { openssl rand -hex "$1"; }
b64() { openssl rand -base64 32; }

cp "$here/.env.staging.example" "$out"
chmod 600 "$out"
set_var() { # set_var NAME VALUE (value never appears in a command line other than this process)
  local name="$1" value="$2"
  awk -v n="$name" -v v="$value" 'BEGIN{FS=OFS="="} $1==n && !done {print n"="v; done=1; next} {print}' "$out" > "$out.tmp"
  mv "$out.tmp" "$out"; chmod 600 "$out"
}
set_var POSTGRES_ADMIN_PASSWORD "$(hex 24)"
set_var DPDP_MIGRATOR_DB_PASSWORD "$(hex 24)"
set_var DPDP_APP_DB_PASSWORD "$(hex 24)"
set_var DPDP_AUTH_DB_PASSWORD "$(hex 24)"
set_var DPDP_PLATFORM_DB_PASSWORD "$(hex 24)"
set_var REDIS_PASSWORD "$(hex 24)"
set_var S3_ACCESS_KEY_ID "$(hex 16)"
set_var S3_SECRET_ACCESS_KEY "$(hex 24)"
set_var BETTER_AUTH_SECRET "$(hex 32)"
set_var ENCRYPTION_MASTER_KEY_V1 "$(b64)"
set_var LOOKUP_HMAC_KEY "$(b64)"
set_var APP_BASE_URL "http://localhost:3000"
set_var PUBLIC_BASE_URL "http://localhost:3000"
set_var BETTER_AUTH_URL "http://localhost:3000"
set_var S3_ENDPOINT "http://objectstore:9000"
set_var SMTP_HOST "mailpit"
set_var SMTP_PORT "1025"
echo "wrote $out (random secrets; APP_BASE_URL, S3_ENDPOINT and SMTP_* point at a local stack: change them for real use)"
echo "still empty on purpose: BACKUP_AGE_RECIPIENT (age-keygen), SMTP_USER, SMTP_PASSWORD"
