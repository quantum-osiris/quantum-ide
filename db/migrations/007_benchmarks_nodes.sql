-- PostgreSQL 15+. Apply once as the migrator after 006.
-- Organization-wide execution summary inputs. Keep source IDs, timestamps,
-- JSON and evidence classes. The importer maps created_by/registered_by to
-- verified Neon identities. Execution receipts themselves remain in 002.
begin;
set local lock_timeout = '5s';

create table qal.benchmark_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references qal.organizations(id),
  workspace_id uuid references qal.workspaces(id),
  project_id uuid,
  title text not null check (char_length(title) between 1 and 200),
  source_sha256 text not null check (source_sha256 ~ '^[0-9a-f]{64}$'),
  shots integer not null check (shots between 64 and 100000),
  backends jsonb not null default '[]' check (jsonb_typeof(backends) = 'array'),
  results jsonb not null default '[]' check (jsonb_typeof(results) = 'array'),
  evidence_class text not null default 'SIMULATED' check (evidence_class in ('SIMULATED','MIXED_ESTIMATE')),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  foreign key (org_id, project_id) references qal.projects(org_id, id)
);
create index benchmark_runs_org on qal.benchmark_runs (org_id, created_at desc, id);
create trigger immutable before update or delete or truncate on qal.benchmark_runs
  for each statement execute function qal.immutable();

create table qal.substrate_nodes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references qal.organizations(id),
  workspace_id uuid references qal.workspaces(id),
  node_id text not null check (char_length(node_id) between 4 and 128),
  substrate_role text not null check (substrate_role in ('NODE_ALPHA_ANDROID','NODE_BETA_DESKTOP')),
  display_name text not null check (char_length(display_name) between 2 and 160),
  registered_by uuid not null,
  key_id text not null check (char_length(key_id) between 4 and 128),
  public_key_pem text not null,
  signature_algorithm text not null check (signature_algorithm in ('Ed25519','ECDSA_P256')),
  key_backing text not null check (key_backing in (
    'ANDROID_KEYSTORE_STRONGBOX','ANDROID_KEYSTORE_TEE','SOFTWARE_EPHEMERAL','DESKTOP_SOFTWARE_KEYRING'
  )),
  capabilities jsonb not null default '{}',
  status text not null default 'ACTIVE' check (status in ('ACTIVE','OFFLINE','REVOKED')),
  last_heartbeat_at timestamptz not null default now(),
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  unique (org_id, node_id)
);
create index substrate_nodes_org on qal.substrate_nodes (org_id, last_heartbeat_at desc, node_id);

do $$
declare t regclass;
begin
  foreach t in array array['qal.benchmark_runs','qal.substrate_nodes']::regclass[] loop
    execute format('alter table %s enable row level security', t);
    execute format('alter table %s force row level security', t);
    execute format('revoke all on %s from public, qal_app, qal_import, qal_worker', t);
    execute format('grant select, insert on %s to qal_import', t);
    execute format('create policy import_read on %s for select to qal_import
      using (org_id = nullif(current_setting(''qal.import_org'', true), '''')::uuid)', t);
    execute format('create policy import_insert on %s for insert to qal_import
      with check (org_id = nullif(current_setting(''qal.import_org'', true), '''')::uuid)', t);
    -- An ordinary verified email session carries no enterprise SSO proof.
    execute format('create policy member_read on %s for select to qal_app using (
      qal.allowed(org_id, false) and org_id in (
        select o.id from qal.organizations o
        join qal.organization_members m on m.org_id=o.id and m.user_id=qal.actor()
        where o.sso_enforced is false and m.role=qal.role_in(o.id)
      ))', t);
  end loop;
end $$;

-- Runtime access is append-only for benchmarks and read-only for node status.
-- Node public keys and capabilities do not belong in the summary.
grant select (org_id, node_id, substrate_role, display_name, status, last_heartbeat_at)
  on qal.substrate_nodes to qal_app;
grant select, insert on qal.benchmark_runs to qal_app;
create policy self_insert on qal.benchmark_runs for insert to qal_app with check (
  qal.allowed(org_id, true) and created_by=qal.actor()
  and org_id in (
    select o.id from qal.organizations o
    join qal.organization_members m on m.org_id=o.id and m.user_id=qal.actor()
    where o.sso_enforced is false and m.role=qal.role_in(o.id)
  )
  and (workspace_id is null or exists (
    select 1 from qal.workspaces w
    join qal.horus_memberships h on h.org_id=w.org_id and h.workspace_id=w.id
    where w.org_id=benchmark_runs.org_id and w.id=benchmark_runs.workspace_id
      and h.user_id=qal.actor() and h.role in ('owner','admin','operator','member')
  ))
  and (project_id is null or exists (
    select 1 from qal.projects p where p.org_id=benchmark_runs.org_id
      and p.workspace_id=benchmark_runs.workspace_id and p.id=benchmark_runs.project_id and not p.archived
  ))
);
commit;
