#!/usr/bin/env bash
# Smoke test of the built images on the staging Compose stack (without ClamAV). Used by CI.
#
#   infrastructure/staging/smoke-test.sh [web-image] [worker-image] [migrate-image]
#       defaults: dpdp-web:local dpdp-worker:local dpdp-migrate:local
#
# Checks, in a throwaway Compose project with random secrets:
#   1. migrate (prisma migrate deploy + seed-reference) exits 0 and loaded the reference set;
#   2. GET /api/ready of the web container is 200 with every dependency ok;
#   3. GET /ready of the worker container is 200 with every dependency ok. The worker loads every module
#      it uses at start, so this also proves its slimmed dependency set (apps/worker/Dockerfile) resolves;
#   4. the worker image renders a PDF with its Chromium (read-only root filesystem, as configured);
#   5. the database has exactly one active trial plan and the reference agreement versions;
#   6. the worker logged no error.
# Always removes the project, its volumes and the env file. Exit 0 only if every check passed.
set -euo pipefail
cd "$(dirname "$0")/../.."
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'

web_image="${1:-dpdp-web:local}"
worker_image="${2:-dpdp-worker:local}"
migrate_image="${3:-dpdp-migrate:local}"
port="${SMOKE_WEB_PORT:-3390}"
project="${SMOKE_PROJECT:-dpdp-smoke}"

work="$(mktemp -d)"
envfile="$work/smoke.env"
bash infrastructure/staging/generate-env.sh "$envfile" >/dev/null
setv() { # setv NAME VALUE: replace NAME's line in the env file
  awk -v n="$1" -v v="$2" 'BEGIN{FS=OFS="="} $1==n && !done {print n"="v; done=1; next} {print}' "$envfile" > "$envfile.tmp"
  mv "$envfile.tmp" "$envfile"
}
setv WEB_IMAGE "$web_image"
setv WORKER_IMAGE "$worker_image"
setv MIGRATE_IMAGE "$migrate_image"
setv WEB_PORT "$port"
setv APP_BASE_URL "http://localhost:$port"
setv PUBLIC_BASE_URL "http://localhost:$port"
setv BETTER_AUTH_URL "http://localhost:$port"

# Docker on Windows (Git Bash) needs a native path; on Linux this is the same path.
envfile_arg="$envfile"
command -v cygpath >/dev/null 2>&1 && envfile_arg="$(cygpath -m "$envfile")"
compose() {
  docker compose -p "$project" \
    -f infrastructure/staging/docker-compose.staging.yml \
    -f infrastructure/staging/docker-compose.smoke.yml \
    --env-file "$envfile_arg" "$@"
}
cleanup() {
  compose down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf -- "${work:?}"
}
trap cleanup EXIT
failed() {
  echo "SMOKE TEST FAILED: $1" >&2
  compose ps -a >&2 || true
  compose logs --no-color --tail 60 migrate web worker >&2 || true
  exit 1
}

echo "== starting the stack ($web_image, $worker_image, $migrate_image)"
compose up -d --wait --wait-timeout 300 web worker || failed "the stack did not become healthy"

echo "== 1. migrate and reference data"
compose logs --no-color migrate | grep -q 'reference set staging:' || failed "migrate did not load the reference set"
compose logs --no-color migrate | grep 'reference set staging:' | sed 's/^[^|]*| //'

echo "== 2. web /api/ready"
ready="$(curl -sS "http://127.0.0.1:$port/api/ready")" || failed "web /api/ready did not answer"
echo "$ready"
[ "$ready" = '{"status":"ready","checks":{"database":"ok","redis":"ok","object_store":"ok"},"failed":[]}' ] \
  || failed "web is not ready"

echo "== 3. worker /ready"
compose exec -T worker node -e "fetch('http://127.0.0.1:8081/ready').then(async (r) => {
  const t = await r.text(); console.log(r.status, t);
  const b = JSON.parse(t);
  process.exit(r.status === 200 && b.status === 'ready' && b.checks.object_store === 'ok' ? 0 : 1);
}, () => process.exit(1))" || failed "worker is not ready"

echo "== 4. worker renders a PDF"
compose exec -T worker node --input-type=module -e "
import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, executablePath: process.env.PDF_CHROMIUM_PATH });
const page = await browser.newPage({ javaScriptEnabled: false });
await page.setContent('<h1>Synthetic smoke test</h1>');
const pdf = await page.pdf();
await browser.close();
console.log('pdf bytes', pdf.length);
if (pdf.subarray(0, 5).toString() !== '%PDF-') process.exit(1);" || failed "the worker could not render a PDF"

echo "== 5. reference data in the database"
admin_user="$(awk -F= '$1=="POSTGRES_ADMIN_USER"{print $2}' "$envfile")"
PGPASSWORD="$(awk -F= '$1=="POSTGRES_ADMIN_PASSWORD"{print $2}' "$envfile")" \
  compose exec -T -e PGPASSWORD postgres psql -U "$admin_user" -d dpdp -Atq -v ON_ERROR_STOP=1 -c \
  "SELECT (SELECT count(*) FROM plans WHERE is_trial AND is_active) = 1
      AND (SELECT count(*) FROM agreement_documents WHERE version = 'staging-1') = 3
      AND (SELECT count(*) FROM users) = 0 AND (SELECT count(*) FROM tenants) = 0" \
  | grep -qx t || failed "reference data missing, or users/tenants were created"
echo "one active trial plan, 3 staging agreement versions, no users or tenants"

echo "== 6. worker log"
errors="$(compose logs --no-color --no-log-prefix worker | grep -c '"level":"error"' || true)"
[ "$errors" = 0 ] || failed "the worker logged $errors error line(s)"
echo "no error lines"

echo "SMOKE TEST PASSED"
