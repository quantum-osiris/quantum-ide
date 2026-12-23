#!/usr/bin/env bash
# Disposable, empty, local PostgreSQL only. Requires the two migrations and a local test administrator.
set -euo pipefail
[[ "${QAL_LOCAL_PG_TEST:-}" == 1 && "${PGHOST:-}" == 127.0.0.1 && -z "${VERCEL:-}" ]] || exit 2
export QAL_IMPORT_ORG=60000000-0000-4000-8000-000000000001
export QAL_SOURCE_READ_URL="postgres://$PGUSER:$PGPASSWORD@$PGHOST:$PGPORT/$PGDATABASE"
export QAL_IMPORT_DIRECT_URL="$QAL_SOURCE_READ_URL"
sql() { psql -Xq -v ON_ERROR_STOP=1 "$@"; }
transfer() { node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/neon-project-transfer.mjs "$@"; }
sql <<'SQL'
create table public.projects as select id,org_id,workspace_id,created_by,name,description,
  language,source_code,compiled_qasm,zenodo_doi,archived,created_at,updated_at from qal.projects with no data;
insert into public.projects select md5('qal-migrate-'||i)::uuid,
  '60000000-0000-4000-8000-000000000001',gen_random_uuid(),gen_random_uuid(),'test '||i,
  'λ','openqasm3','OPENQASM 3.0;',null,null,i%2=0,clock_timestamp(),clock_timestamp() from generate_series(1,101) i;
SQL
if transfer --check; then exit 1; fi
transfer --apply
transfer --check
transfer --apply | grep '"inserted":0'
sql <<'SQL'
insert into public.projects select '00000000-0000-4000-8000-000000000001',org_id,workspace_id,created_by,name,description,
  language,source_code,compiled_qasm,zenodo_doi,archived,created_at,updated_at from public.projects limit 1;
update public.projects set name='changed' where name='test 80';
SQL
if transfer --apply; then exit 1; fi
[[ "$(sql -Atc 'select count(*) from qal.projects')" == 101 ]]
echo 'PASS transfer: 101-row import, parity, idempotency and full rollback on drift'
