#!/usr/bin/env bash
# Local development services (DEVELOPMENT ONLY — every secret in here is a
# throwaway dev value; production uses a hosted Supabase project).
#
#   infra/local/dev-services.sh up      start everything, migrate, write apps/web/.env.local
#   infra/local/dev-services.sh down    stop containers and the gateway
#   infra/local/dev-services.sh status  show what is running
#   infra/local/dev-services.sh reset   down + drop the dev database
#
# Requires: PostgreSQL 15+ on localhost:5432 (superuser postgres/postgres by
# default), Docker, Node 20+. Override with PG_ADMIN_URL / DB_NAME.
#
# Services:
#   PostgreSQL         localhost:5432   database $DB_NAME (public + auth schemas)
#   Supabase Auth      127.0.0.1:9999   supabase/gotrue (the server behind Supabase Auth)
#   Auth gateway       localhost:54321  /auth/v1/* → Supabase Auth (same URL shape as hosted Supabase)
#   Mailpit            localhost:8025   catches every email (web UI + API); SMTP on 1025
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
RUN="$HERE/.run"
mkdir -p "$RUN"

PG_ADMIN_URL="${PG_ADMIN_URL:-postgres://postgres:postgres@localhost:5432/postgres}"
DB_NAME="${DB_NAME:-platform_dev}"
DB_URL="${PG_ADMIN_URL%/*}/$DB_NAME"
AUTH_IMAGE="supabase/gotrue:v2.170.0"
MAIL_IMAGE="axllent/mailpit:v1.21"
JWT_SECRET="dev-only-jwt-secret-change-me-0123456789abcdef"   # dev only
AUTH_DB_PASSWORD="auth_dev_password"                          # dev only
APP_DB_PASSWORD="web_app_dev_password"                        # dev only
SITE_URL="${SITE_URL:-http://localhost:3000}"
GATEWAY="http://localhost:54321"

psql_admin() { psql "$PG_ADMIN_URL" -v ON_ERROR_STOP=1 -qAt "$@"; }
psql_db()    { psql "$DB_URL" -v ON_ERROR_STOP=1 -qAt "$@"; }

up() {
  echo "▸ database $DB_NAME"
  if [ "$(psql_admin -c "select 1 from pg_database where datname = '$DB_NAME'")" != "1" ]; then
    psql_admin -c "create database $DB_NAME"
  fi

  echo "▸ roles and auth schema"
  psql_db <<SQL
do \$\$ begin
  if not exists (select from pg_roles where rolname = 'supabase_auth_admin') then
    create role supabase_auth_admin login password '$AUTH_DB_PASSWORD' noinherit createrole;
  end if;
end \$\$;
create schema if not exists auth authorization supabase_auth_admin;
grant create on database $DB_NAME to supabase_auth_admin;
SQL

  echo "▸ migrations"
  (cd "$ROOT/packages/db" && DATABASE_URL="$DB_URL" node scripts/migrate.mjs)
  # Plan catalogue (pricing hypotheses; nothing is sold until approved and billing is enabled).
  (cd "$ROOT/packages/db" && DATABASE_URL="$DB_URL" node scripts/seed-plans.mjs)

  # The web server connects as web_app: a login role with NO table privileges of
  # its own. It can only act by switching to anon/authenticated per request, so a
  # query that forgets to set the user context fails closed instead of bypassing RLS.
  psql_db <<SQL
do \$\$ begin
  if not exists (select from pg_roles where rolname = 'web_app') then
    create role web_app login password '$APP_DB_PASSWORD' noinherit;
  end if;
end \$\$;
grant anon, authenticated to web_app;
-- Server-side only: storing marketplace API results in the shared cache.
grant marketplace_writer to web_app;
-- Server-side only: billing webhooks and the development billing simulator.
grant billing_writer to web_app;
SQL

  echo "▸ mailpit"
  if ! docker ps --format '{{.Names}}' | grep -qx mailpit-dev; then
    docker rm -f mailpit-dev >/dev/null 2>&1 || true
    docker run -d --name mailpit-dev --network host \
      -e MP_SMTP_BIND_ADDR=127.0.0.1:1025 -e MP_UI_BIND_ADDR=127.0.0.1:8025 \
      "$MAIL_IMAGE" >/dev/null
  fi

  echo "▸ auth gateway"
  if ! { [ -f "$RUN/gateway.pid" ] && kill -0 "$(cat "$RUN/gateway.pid")" 2>/dev/null; }; then
    nohup node "$HERE/auth-gateway.mjs" >"$RUN/gateway.log" 2>&1 &
    echo $! >"$RUN/gateway.pid"
  fi

  echo "▸ supabase auth"
  if ! docker ps --format '{{.Names}}' | grep -qx gotrue-dev; then
    docker rm -f gotrue-dev >/dev/null 2>&1 || true
    docker run -d --name gotrue-dev --network host \
      -e GOTRUE_API_HOST=127.0.0.1 -e PORT=9999 \
      -e API_EXTERNAL_URL="$GATEWAY/auth/v1" \
      -e GOTRUE_DB_DRIVER=postgres \
      -e DATABASE_URL="postgres://supabase_auth_admin:$AUTH_DB_PASSWORD@127.0.0.1:5432/$DB_NAME?search_path=auth" \
      -e GOTRUE_SITE_URL="$SITE_URL" \
      -e GOTRUE_URI_ALLOW_LIST="$SITE_URL/**" \
      -e GOTRUE_JWT_SECRET="$JWT_SECRET" -e GOTRUE_JWT_EXP=3600 -e GOTRUE_JWT_AUD=authenticated \
      -e GOTRUE_JWT_ADMIN_ROLES=service_role \
      -e GOTRUE_DISABLE_SIGNUP=false -e GOTRUE_EXTERNAL_EMAIL_ENABLED=true \
      -e GOTRUE_MAILER_AUTOCONFIRM=false \
      -e GOTRUE_PASSWORD_MIN_LENGTH=8 \
      -e GOTRUE_SECURITY_REFRESH_TOKEN_ROTATION_ENABLED=true \
      -e GOTRUE_SMTP_HOST=127.0.0.1 -e GOTRUE_SMTP_PORT=1025 \
      -e GOTRUE_SMTP_ADMIN_EMAIL=noreply@example.test -e GOTRUE_SMTP_SENDER_NAME="Account" \
      -e GOTRUE_SMTP_MAX_FREQUENCY=1s -e GOTRUE_RATE_LIMIT_EMAIL_SENT=1000 \
      -e GOTRUE_MAILER_TEMPLATES_CONFIRMATION="$GATEWAY/templates/confirmation.html" \
      -e GOTRUE_MAILER_TEMPLATES_RECOVERY="$GATEWAY/templates/recovery.html" \
      -e GOTRUE_MAILER_TEMPLATES_EMAIL_CHANGE="$GATEWAY/templates/email_change.html" \
      -e GOTRUE_MAILER_SUBJECTS_CONFIRMATION="Confirm your email address" \
      -e GOTRUE_MAILER_SUBJECTS_RECOVERY="Reset your password" \
      -e GOTRUE_MAILER_SUBJECTS_EMAIL_CHANGE="Confirm your new email address" \
      "$AUTH_IMAGE" >/dev/null
  fi

  for _ in $(seq 1 30); do
    curl -fs "$GATEWAY/auth/v1/health" >/dev/null 2>&1 && break
    sleep 1
  done
  curl -fs "$GATEWAY/auth/v1/health" >/dev/null || { echo "auth did not become healthy"; docker logs --tail 30 gotrue-dev; exit 1; }

  local env_file="$ROOT/apps/web/.env.local"
  if [ ! -f "$env_file" ]; then
    echo "▸ writing $env_file"
    local anon_key
    anon_key="$(JWT_SECRET="$JWT_SECRET" node -e '
      const c=require("node:crypto");const b=o=>Buffer.from(JSON.stringify(o)).toString("base64url");
      const h=b({alg:"HS256",typ:"JWT"}),p=b({role:"anon",iss:"supabase-local",iat:1700000000,exp:2000000000});
      const s=c.createHmac("sha256",process.env.JWT_SECRET).update(h+"."+p).digest("base64url");
      console.log(h+"."+p+"."+s)')"
    cat >"$env_file" <<ENV
# Generated by infra/local/dev-services.sh — local development only.
APP_URL=$SITE_URL
SUPABASE_URL=$GATEWAY
SUPABASE_ANON_KEY=$anon_key
DATABASE_URL=postgres://web_app:$APP_DB_PASSWORD@localhost:5432/$DB_NAME
ENV
  fi

  echo "✓ ready — app env: apps/web/.env.local · mail: http://localhost:8025"
}

down() {
  docker rm -f gotrue-dev mailpit-dev >/dev/null 2>&1 || true
  if [ -f "$RUN/gateway.pid" ]; then kill "$(cat "$RUN/gateway.pid")" 2>/dev/null || true; rm -f "$RUN/gateway.pid"; fi
  echo "✓ stopped"
}

status() {
  docker ps --filter name=gotrue-dev --filter name=mailpit-dev --format '{{.Names}}\t{{.Status}}'
  curl -fs "$GATEWAY/auth/v1/health" && echo || echo "auth gateway: down"
}

reset() {
  down
  psql_admin -c "drop database if exists $DB_NAME with (force)"
  echo "✓ database $DB_NAME dropped"
}

case "${1:-}" in
  up) up ;; down) down ;; status) status ;; reset) reset ;;
  *) echo "usage: $0 up|down|status|reset"; exit 2 ;;
esac
