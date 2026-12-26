-- After 010. Personal projects are owner-private. Organization records
-- are tenant-scoped even when a UUID is shared by the two project namespaces.
begin;
set local lock_timeout = '5s';

create unique index if not exists workspaces_tenant_id on qal.workspaces(org_id,id);
create table qal.tasks (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references qal.organizations (id) on delete cascade,
  project_id uuid not null,
  title text not null check (char_length(title) between 1 and 240),
  status text not null default 'todo' check (status in ('todo', 'doing', 'done', 'blocked', 'failed')),
  dag_spec jsonb not null default '{}'::jsonb,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (org_id,project_id) references qal.projects(org_id,id),
  unique (org_id,project_id,id)
);

create index idx_tasks_org_project on qal.tasks (org_id, project_id);

-- Preserve historical key ciphertext without exposing a second vault to
-- the runtime. Only the migration owner can import these two archives.
create table qal.tenant_api_keys (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references qal.organizations (id) on delete cascade,
  provider text not null check (provider in ('ibm_quantum', 'ionq', 'aws_braket', 'openai', 'anthropic')),
  label text not null check (char_length(label) between 1 and 80),
  ciphertext bytea not null,
  key_fingerprint text not null,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

create index idx_tenant_api_keys_org on qal.tenant_api_keys (org_id) where revoked_at is null;

create table qal.substrate_pairings (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references qal.organizations (id) on delete cascade,
  workspace_id uuid,
  alpha_node_id text not null,
  beta_node_id text not null,
  pairing_challenge_sha256 text not null check (pairing_challenge_sha256 ~ '^[0-9a-f]{64}$'),
  alpha_signature_hex text not null,
  beta_signature_hex text not null,
  status text not null default 'PAIRED' check (status in ('PENDING', 'PAIRED', 'REVOKED', 'EXPIRED')),
  paired_by uuid not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  foreign key (org_id,workspace_id) references qal.workspaces(org_id,id),
  unique (org_id, alpha_node_id, beta_node_id)
);

create table qal.osiris_tasks (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references qal.osiris_projects(id) on delete cascade,
  title       text not null check (char_length(title) between 1 and 400),
  status      text not null default 'todo' check (status in ('todo', 'doing', 'done')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique(project_id,id)
);
create index osiris_tasks_project_idx on qal.osiris_tasks (project_id);

create function qal.osiris_touch_task() returns trigger
  language plpgsql set search_path = '' as $$
begin
  new.updated_at := clock_timestamp();
  return new;
end;
$$;
revoke all on function qal.osiris_touch_task() from public;
create trigger osiris_touch_task before update on qal.osiris_tasks
  for each row execute function qal.osiris_touch_task();

create table qal.osiris_proposal_requests (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  task_id uuid not null,
  objective text not null check (char_length(objective) between 1 and 4000 and objective ~ '[^[:space:]]'),
  status text not null default 'queued' check (status in ('queued', 'processing', 'saved')),
  lease_id uuid,
  lease_expires_at timestamptz,
  created_at timestamptz not null default now(),
  constraint osiris_proposal_request_task_fkey foreign key (project_id, task_id)
    references qal.osiris_tasks (project_id, id),
  constraint osiris_proposal_request_lease check (
    (status = 'processing' and lease_id is not null and lease_expires_at is not null)
    or (status <> 'processing' and lease_id is null and lease_expires_at is null)
  ),
  unique (project_id, task_id, id)
);
create index osiris_proposal_requests_queue_idx on qal.osiris_proposal_requests (created_at, id)
  where status <> 'saved';
create index osiris_proposal_requests_project_idx on qal.osiris_proposal_requests (project_id, created_at desc);
create unique index osiris_proposal_requests_active_task_idx on qal.osiris_proposal_requests (project_id, task_id)
  where status <> 'saved';

create table qal.osiris_dispositions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid references qal.organizations (id),
  project_id uuid,
  task_id uuid,
  council_task_id text not null,
  objective_sha256 text not null check (objective_sha256 ~ '^[0-9a-f]{64}$'),
  objective_excerpt text not null default '',
  decision text not null check (
    decision in (
      'PENDING_HUMAN_APPROVAL',
      'REVISION_REQUESTED',
      'HELD_BY_REVIEW',
      'QUARANTINED',
      'REJECTED',
      'FAILED'
    )
  ),
  reason text not null default '',
  aiden_verdict text check (aiden_verdict in ('PROCEED', 'REVISE', 'STOP')),
  allow_cloud boolean not null default false,
  receipt_kind text not null default 'agents.task',
  receipt_hash text not null check (receipt_hash ~ '^[0-9a-f]{64}$'),
  executed boolean not null default false check (executed = false),
  created_by uuid,
  routes jsonb not null default '[]'::jsonb,
  request_id uuid unique,
  created_at timestamptz not null default now(),
  unique (org_id,id),
  unique (org_id,council_task_id),
  foreign key (org_id,project_id) references qal.projects(org_id,id),
  foreign key (org_id,project_id,task_id) references qal.tasks(org_id,project_id,id),
  foreign key (project_id,task_id,request_id) references qal.osiris_proposal_requests(project_id,task_id,id),
  check ((org_id is null and project_id is not null and task_id is not null and request_id is not null and not allow_cloud)
      or (org_id is not null and request_id is null and (project_id is not null or task_id is null)))
);
create index osiris_dispositions_project_idx on qal.osiris_dispositions (project_id,created_at desc);
create index osiris_dispositions_org_idx on qal.osiris_dispositions (org_id,created_at desc);
create unique index osiris_private_council on qal.osiris_dispositions(council_task_id) where org_id is null;
create trigger immutable before update or delete or truncate on qal.osiris_dispositions
  for each statement execute function qal.immutable();

-- Operator allowlist uses verified Neon subjects. Organization admins have
-- no implicit access to this console or to individual workers' lease data.
create table qal.osiris_platform_developers (user_id uuid primary key);

do $$
declare t regclass;
begin
  foreach t in array array['qal.osiris_tasks','qal.osiris_proposal_requests','qal.osiris_dispositions',
      'qal.osiris_platform_developers','qal.tasks','qal.tenant_api_keys','qal.substrate_pairings']::regclass[] loop
    execute format('alter table %s enable row level security', t);
    execute format('alter table %s force row level security', t);
    execute format('revoke all on %s from public, qal_app, qal_import, qal_worker', t);
  end loop;
end $$;

-- Revalidate the active role against the current membership inside each query.
create function qal.mission_access(tenant uuid, writing boolean) returns boolean
language sql stable set search_path=pg_catalog as $$
  select qal.horus_eligible() and exists (
    select 1 from qal.organization_members m
    join qal.organizations o on o.id=m.org_id
    join qal.horus_memberships h on (h.org_id,h.user_id)=(m.org_id,m.user_id)
    where m.user_id=qal.actor() and not o.sso_enforced and m.role=qal.role_in(o.id)
      and (tenant is null or m.org_id=tenant) and qal.allowed(m.org_id,writing)
      and (not writing or h.role <> 'viewer'))
$$;
revoke all on function qal.mission_access(uuid,boolean) from public;
grant execute on function qal.mission_access(uuid,boolean) to qal_app;

grant select on qal.tasks to qal_app;
create policy tenant on qal.tasks for select to qal_app using (qal.mission_access(org_id,false));

alter table qal.osiris_projects alter column owner_id set default qal.actor();
grant insert (id,name,description) on qal.osiris_projects to qal_app;
create policy create_personal on qal.osiris_projects for insert to qal_app
  with check (owner_id=qal.actor() and qal.mission_access(null,true));

grant select, insert (id,project_id,title,status), update (title,status) on qal.osiris_tasks to qal_app;
grant select (id,project_id,task_id,objective,status,created_at),
  insert (id,project_id,task_id,objective) on qal.osiris_proposal_requests to qal_app;
create policy personal_select on qal.osiris_tasks for select to qal_app
  using (qal.mission_access(null,false) and exists
    (select 1 from qal.osiris_projects p where p.id=osiris_tasks.project_id and p.owner_id=qal.actor()));
create policy personal_insert on qal.osiris_tasks for insert to qal_app
  with check (qal.mission_access(null,true) and exists
    (select 1 from qal.osiris_projects p where p.id=osiris_tasks.project_id and p.owner_id=qal.actor() and not p.archived));
create policy personal_update on qal.osiris_tasks for update to qal_app
  using (qal.mission_access(null,true) and exists
    (select 1 from qal.osiris_projects p where p.id=osiris_tasks.project_id and p.owner_id=qal.actor() and not p.archived));
create policy personal_select on qal.osiris_proposal_requests for select to qal_app
  using (qal.mission_access(null,false) and exists
    (select 1 from qal.osiris_projects p where p.id=osiris_proposal_requests.project_id and p.owner_id=qal.actor()));
create policy personal_insert on qal.osiris_proposal_requests for insert to qal_app
  with check (qal.mission_access(null,true) and exists
    (select 1 from qal.osiris_projects p where p.id=osiris_proposal_requests.project_id and p.owner_id=qal.actor() and not p.archived));

grant select, insert on qal.osiris_dispositions to qal_app;
create policy personal on qal.osiris_dispositions for select to qal_app
  using (org_id is null and qal.mission_access(null,false) and exists
    (select 1 from qal.osiris_projects p where p.id=osiris_dispositions.project_id and p.owner_id=qal.actor()));
create policy tenant on qal.osiris_dispositions for select to qal_app
  using (org_id is not null and qal.mission_access(org_id,false));
create policy tenant_append on qal.osiris_dispositions for insert to qal_app
  with check (org_id is not null and created_by=qal.actor() and qal.mission_access(org_id,true)
    and not executed and not allow_cloud);

-- These two definer functions are for a separately provisioned local worker.
-- They never run a model, execute a proposal or grant worker access to tables.
create function qal.osiris_claim_proposal_request(p_request_id uuid default null)
  returns table (id uuid, lease_id uuid, objective text)
  language sql security definer set search_path = '' as $$
  with candidate as (
    select r.id from qal.osiris_proposal_requests r
    join qal.osiris_projects p on p.id = r.project_id
    where not p.archived and (p_request_id is null or r.id = p_request_id)
      and (r.status = 'queued' or (r.status = 'processing' and r.lease_expires_at <= clock_timestamp()))
    order by r.created_at, r.id
    limit 1 for update of r skip locked
  )
  update qal.osiris_proposal_requests r
  set status = 'processing', lease_id = gen_random_uuid(), lease_expires_at = clock_timestamp() + interval '30 minutes'
  from candidate where r.id = candidate.id
  returning r.id, r.lease_id, r.objective;
$$;

create function qal.osiris_finish_proposal_request(p_request_id uuid, p_lease_id uuid, p_disposition jsonb)
  returns setof qal.osiris_dispositions
  language plpgsql security definer set search_path = '' as $$
declare
  request qal.osiris_proposal_requests;
  saved qal.osiris_dispositions;
begin
  select * into request from qal.osiris_proposal_requests where id = p_request_id for update;
  if not found or request.status <> 'processing' or p_lease_id is null
     or request.lease_id <> p_lease_id or request.lease_expires_at <= clock_timestamp() then
    raise exception 'OSIRIS proposal lease is unavailable' using errcode = '55000';
  end if;
  if p_disposition ->> 'objective_sha256' is distinct from encode(sha256(convert_to(request.objective,'UTF8')),'hex')
     or not exists (select 1 from qal.osiris_projects where id=request.project_id and not archived)
     or p_disposition -> 'allow_cloud' is distinct from 'false'::jsonb
     or p_disposition -> 'executed' is distinct from 'false'::jsonb then
    raise exception 'OSIRIS proposal must be local and proposal-only' using errcode = '22023';
  end if;
  insert into qal.osiris_dispositions (
    project_id, task_id, request_id, council_task_id, objective_sha256, objective_excerpt, decision,
    reason, aiden_verdict, allow_cloud, receipt_kind, receipt_hash, routes, executed
  ) values (
    request.project_id, request.task_id, request.id, p_disposition ->> 'council_task_id',
    p_disposition ->> 'objective_sha256', p_disposition ->> 'objective_excerpt',
    p_disposition ->> 'decision', p_disposition ->> 'reason', p_disposition ->> 'aiden_verdict',
    false, p_disposition ->> 'receipt_kind', p_disposition ->> 'receipt_hash', p_disposition -> 'routes', false
  ) returning * into saved;
  update qal.osiris_proposal_requests
  set status = 'saved', lease_id = null, lease_expires_at = null where id = request.id;
  return next saved;
end;
$$;

revoke all on function qal.osiris_claim_proposal_request(uuid),
  qal.osiris_finish_proposal_request(uuid, uuid, jsonb) from public, qal_app, qal_import;
grant execute on function qal.osiris_claim_proposal_request(uuid),
  qal.osiris_finish_proposal_request(uuid, uuid, jsonb) to qal_worker;

create function qal.osiris_developer_status()
  returns table (queued bigint, processing bigint, retryable bigint, saved bigint)
  language plpgsql security definer set search_path = '' as $$
begin
  if not qal.mission_access(null,false) or not exists (select 1 from qal.osiris_platform_developers d where d.user_id = qal.actor()) then
    raise insufficient_privilege using message = 'Developer access required';
  end if;
  return query select
    count(*) filter (where r.status = 'queued'),
    count(*) filter (where r.status = 'processing' and r.lease_expires_at > statement_timestamp()),
    count(*) filter (where r.status = 'processing' and r.lease_expires_at <= statement_timestamp()),
    count(*) filter (where r.status = 'saved')
  from qal.osiris_proposal_requests r;
end;
$$;
revoke all on function qal.osiris_developer_status() from public, qal_worker, qal_import;
grant execute on function qal.osiris_developer_status() to qal_app;

-- OAuth rotation uses a separate login granted only this NOLOGIN role.
-- Neither the web app nor the CLI worker can enumerate expiring credentials.
do $$
begin
  if not exists (select from pg_roles where rolname='qal_oauth_refresh') then
    create role qal_oauth_refresh nologin nosuperuser nobypassrls;
  elsif exists (select from pg_roles where rolname='qal_oauth_refresh' and
    (rolsuper or rolbypassrls or rolcanlogin or rolcreaterole or rolcreatedb or rolreplication)) then
    raise exception 'unsafe existing qal_oauth_refresh';
  end if;
end $$;
grant usage on schema qal to qal_oauth_refresh;

create function qal.oauth_due(cutoff timestamptz)
returns table (id uuid, provider text)
language sql security definer set search_path=pg_catalog as $$
  select v.id,v.provider from qal.tenant_provider_secrets v
    where v.auth_kind='oauth' and v.provider in ('github','zenodo')
      and v.revoked_at is null and v.encrypted_refresh_token is not null
      and v.expires_at<=cutoff and v.expires_at<=now()+interval '30 minutes'
    order by v.expires_at,v.id limit 50
$$;

-- Hold a row lock for one refresh only. A second worker skips a claimed
-- row and revocation can never be overwritten by a delayed provider reply.
create function qal.oauth_claim(target uuid, service text, cutoff timestamptz)
returns text language sql security definer set search_path=pg_catalog as $$
  select v.encrypted_refresh_token from qal.tenant_provider_secrets v
    where v.id=target and v.provider=service and service in ('github','zenodo')
      and v.auth_kind='oauth' and v.revoked_at is null and v.encrypted_refresh_token is not null
      and v.expires_at<=cutoff and v.expires_at<=now()+interval '30 minutes'
    for update skip locked
$$;

create function qal.oauth_rotate(target uuid, service text, prior text, access_cipher text, refresh_cipher text,
    fingerprint text, expiry timestamptz)
returns boolean language sql security definer set search_path=pg_catalog as $$
  update qal.tenant_provider_secrets v set encrypted_access_token=access_cipher,
    encrypted_refresh_token=refresh_cipher, key_fingerprint=fingerprint, expires_at=expiry,
    updated_at=clock_timestamp()
    where v.id=target and v.provider=service and service in ('github','zenodo')
      and v.auth_kind='oauth' and v.revoked_at is null and v.encrypted_refresh_token=prior
      and v.expires_at<=now()+interval '30 minutes'
      and access_cipher ~ '^v1:[a-f0-9]{24}:[a-f0-9]{32}:[a-f0-9]+$'
      and (refresh_cipher=prior or refresh_cipher ~ '^v1:[a-f0-9]{24}:[a-f0-9]{32}:[a-f0-9]+$')
      and fingerprint ~ '^[a-f0-9]{12}$'
    returning true
$$;
revoke all on function qal.oauth_due(timestamptz), qal.oauth_claim(uuid,text,timestamptz),
  qal.oauth_rotate(uuid,text,text,text,text,text,timestamptz) from public,qal_app,qal_worker,qal_import;
grant execute on function qal.oauth_due(timestamptz), qal.oauth_claim(uuid,text,timestamptz),
  qal.oauth_rotate(uuid,text,text,text,text,text,timestamptz) to qal_oauth_refresh;
commit;
