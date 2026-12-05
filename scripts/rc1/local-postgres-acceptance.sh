#!/usr/bin/env bash
# RC1 BLKR-01: throwaway local PostgreSQL that replays supabase/migrations with Supabase-compatible
# roles, so RLS/grant tests run against a real server instead of production.
# Owner-run (needs sudo once for packages). Never points at a remote database.
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
PGVER="${PGVER:-16}"
DATA="${RC1_PGDATA:-$HOME/.local/share/osiris-rc1-pg}"
PORT="${RC1_PGPORT:-55432}"
BIN="/usr/lib/postgresql/$PGVER/bin"
log() { printf '[rc1-pg] %s\n' "$*"; }

if [ ! -x "$BIN/initdb" ] || [ ! -f "/usr/share/postgresql/$PGVER/extension/vector.control" ]; then
  log "installing postgresql-$PGVER and pgvector from the Ubuntu archive (sudo)"
  sudo apt-get update
  sudo apt-get install -y "postgresql-$PGVER" "postgresql-$PGVER-pgvector"
fi
if [ ! -f "$DATA/PG_VERSION" ]; then
  "$BIN/initdb" -D "$DATA" -U postgres --auth=trust >/dev/null
fi
"$BIN/pg_ctl" -D "$DATA" -o "-p $PORT -k $DATA -c listen_addresses=''" -l "$DATA/server.log" status >/dev/null 2>&1 \
  || "$BIN/pg_ctl" -D "$DATA" -o "-p $PORT -k $DATA -c listen_addresses=''" -l "$DATA/server.log" -w start
PSQL=("$BIN/psql" -h "$DATA" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -q)

DB="rc1_$(date +%s)"
"${PSQL[@]}" -d postgres -c "create database $DB"
log "database $DB (unix socket only, no TCP listener)"

# Minimal Supabase surface the migrations depend on. auth.uid() reads the same
# request.jwt.claims setting PostgREST sets, so tests impersonate users with set_config.
"${PSQL[@]}" -d "$DB" <<'SQL'
do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin noinherit bypassrls; end if;
end $$;
create schema if not exists extensions;
create schema if not exists auth;
create table if not exists auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb, created_at timestamptz default now());
create or replace function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')::uuid $$;
create or replace function auth.role() returns text language sql stable as
  $$ select current_setting('request.jwt.claims', true)::jsonb ->> 'role' $$;
create or replace function auth.jwt() returns jsonb language sql stable as
  $$ select coalesce(current_setting('request.jwt.claims', true), '{}')::jsonb $$;
grant usage on schema public, auth, extensions to anon, authenticated, service_role;
grant execute on all functions in schema auth to anon, authenticated, service_role;
SQL

for f in "$REPO"/supabase/migrations/*.sql; do
  log "apply $(basename "$f")"
  "${PSQL[@]}" -d "$DB" -f "$f"
done
log "migrations applied; run: ${PSQL[*]} -d $DB -f $REPO/scripts/rc1/postgres-acceptance.sql"
"${PSQL[@]}" -d "$DB" -f "$REPO/scripts/rc1/postgres-acceptance.sql"
log "PASS ($DB kept for inspection; drop with: ${PSQL[*]} -d postgres -c 'drop database $DB')"
