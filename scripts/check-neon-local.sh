#!/usr/bin/env bash
# Rehearse against a fresh, password-protected, temporary PostgreSQL 15+ cluster.
set -euo pipefail
umask 077
if [[ -n "${VERCEL:-}" || "$EUID" == 0 ]]; then exit 2; fi
for tool in initdb pg_ctl psql openssl; do command -v "$tool" >/dev/null; done
tmp=$(mktemp -d)
export PGDATA="$tmp/db" PGHOST=127.0.0.1 PGPORT="${QAL_PG_TEST_PORT:-54938}"
export PGUSER=qal_rehearsal PGDATABASE=postgres QAL_LOCAL_PG_TEST=1
[[ "$PGPORT" =~ ^[0-9]{4,5}$ ]] || exit 2
unset PGSERVICE PGHOSTADDR PGOPTIONS PGSSLMODE
openssl rand -hex 32 > "$tmp/key"
PGPASSWORD=$(cat "$tmp/key")
export PGPASSWORD
stop_cluster() {
  if [[ -s "$PGDATA/postmaster.pid" ]]; then pg_ctl -m fast -w stop >/dev/null; fi
  rm -rf -- "$tmp"
}
trap stop_cluster EXIT
initdb -D "$PGDATA" -U "$PGUSER" -E UTF8 --locale=C -A scram-sha-256 --pwfile="$tmp/key" --no-sync >/dev/null
pg_ctl -w -l "$tmp/db.log" -o "-h 127.0.0.1 -k '' -p $PGPORT -F" start >/dev/null
export QAL_LOCAL_ADMIN_URL="postgres://$PGUSER:$PGPASSWORD@$PGHOST:$PGPORT/$PGDATABASE"
node scripts/check-neon-branch.mjs --local
psql -Xq -v ON_ERROR_STOP=1 -f db/migrations/001_neon_research_projects.sql
psql -Xq -v ON_ERROR_STOP=1 -f db/migrations/002_neon_workspace.sql
bash scripts/check-project-transfer.sh
