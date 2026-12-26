-- Organization services. Only verified non-SSO sessions enter these policies.
begin;
set local lock_timeout='5s';

create table qal.council_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references qal.organizations (id) on delete cascade,
  workspace_id uuid references qal.workspaces (id) on delete set null,
  project_id uuid references qal.projects (id) on delete set null,
  objective text not null check (char_length(objective) between 8 and 4000),
  status text not null default 'queued' check (
    status in ('queued', 'running', 'awaiting_approval', 'completed', 'failed', 'budget_exceeded', 'cancelled')
  ),
  max_iterations integer not null default 3 check (max_iterations between 1 and 6),
  iterations_completed integer not null default 0 check (iterations_completed >= 0),
  token_budget integer not null default 12000 check (token_budget between 500 and 200000),
  tokens_used integer not null default 0 check (tokens_used >= 0),
  final_disposition_id uuid,
  proposed_patch text,
  receipt_hash text check (receipt_hash is null or receipt_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);


create table qal.council_turns (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references qal.organizations (id) on delete cascade,
  council_run_id uuid not null references qal.council_runs (id) on delete cascade,
  turn_index integer not null check (turn_index >= 0),
  agent_role text not null check (agent_role in ('AURA', 'AIDEN', 'IRIS')),
  verdict text check (verdict is null or verdict in ('PROCEED', 'PASS', 'REVISE', 'QUARANTINE', 'STOP')),
  summary text not null default '',
  content text not null default '',
  tool_calls jsonb not null default '[]'::jsonb,
  tokens_used integer not null default 0 check (tokens_used >= 0),
  artifact_sha256 text check (artifact_sha256 is null or artifact_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  unique (council_run_id, turn_index)
);


create table qal.tenant_webhooks (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references qal.organizations (id) on delete cascade,
  label text not null check (char_length(label) between 2 and 120),
  target_url text not null check (target_url ~ '^https://'),
  encrypted_signing_secret text not null,
  secret_fingerprint text not null default '',
  events text[] not null default array['cli_run.completed', 'disposition.verified']::text[],
  active boolean not null default true,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);


create table qal.webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references qal.organizations (id) on delete cascade,
  webhook_id uuid not null references qal.tenant_webhooks (id) on delete cascade,
  event_type text not null,
  payload_sha256 text not null check (payload_sha256 ~ '^[0-9a-f]{64}$'),
  signature_header text not null,
  http_status integer,
  attempt_count integer not null default 1 check (attempt_count >= 1),
  status text not null default 'pending' check (status in ('pending', 'delivered', 'failed', 'dead_letter')),
  response_excerpt text not null default '',
  next_retry_at timestamptz,
  created_at timestamptz not null default now(),
  delivered_at timestamptz
);


create table qal.tenant_plugins (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references qal.organizations (id) on delete cascade,
  slug text not null check (slug ~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$'),
  name text not null check (char_length(name) between 2 and 120),
  version text not null check (version ~ '^[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9.-]+)?$'),
  kind text not null check (kind in ('qec_decoder', 'transpiler_pass', 'simulator_backend', 'verifier_hook')),
  runtime text not null default 'wasm' check (runtime in ('wasm', 'container_hook')),
  manifest_url text not null check (manifest_url ~ '^https://'),
  sha256_digest text not null check (sha256_digest ~ '^[0-9a-f]{64}$'),
  cpu_limit_ms integer not null default 5000 check (cpu_limit_ms between 100 and 30000),
  memory_limit_mb integer not null default 128 check (memory_limit_mb between 32 and 512),
  allow_network boolean not null default false check (allow_network = false),
  enabled boolean not null default true,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, slug, version)
);


alter table qal.council_runs add unique(org_id,id),
  add foreign key(org_id,workspace_id) references qal.workspaces(org_id,id),
  add foreign key(org_id,project_id) references qal.projects(org_id,id),
  add foreign key(org_id,final_disposition_id) references qal.osiris_dispositions(org_id,id);
alter table qal.council_turns add foreign key(org_id,council_run_id) references qal.council_runs(org_id,id);
alter table qal.tenant_webhooks add unique(org_id,id);
alter table qal.webhook_deliveries add foreign key(org_id,webhook_id) references qal.tenant_webhooks(org_id,id);
create index council_history on qal.council_runs(org_id,created_at desc);
create index hook_history on qal.webhook_deliveries(org_id,created_at desc);

-- One short-lived lease per user and organization. Never store editor contents.
create table qal.workspace_presence (
  org_id uuid not null references qal.organizations(id) on delete cascade,
  user_id uuid not null,
  project_id uuid,
  active_file text not null check(char_length(active_file) between 1 and 120),
  cursor_line integer not null check(cursor_line>0),
  editing_patch boolean not null,
  lease_id uuid not null,
  joined_at timestamptz not null default now(),
  seen_at timestamptz not null default now(),
  primary key(org_id,user_id),
  foreign key(org_id,project_id) references qal.projects(org_id,id) on delete cascade,
  foreign key(org_id,user_id) references qal.organization_members(org_id,user_id) on delete cascade
);
create function qal.service_member(tenant uuid) returns boolean
language sql stable set search_path=pg_catalog as $$
  select qal.horus_eligible() and qal.allowed(tenant,false) and exists(
    select from qal.organization_members m join qal.organizations o on o.id=m.org_id
    where o.id=tenant and not o.sso_enforced and m.user_id=qal.actor() and m.role=qal.role_in(tenant))
$$;
revoke all on function qal.service_member(uuid) from public;
grant execute on function qal.service_member(uuid) to qal_app;
do $$
declare t regclass;
begin
  foreach t in array array['qal.council_runs','qal.council_turns','qal.tenant_plugins',
     'qal.tenant_webhooks','qal.webhook_deliveries','qal.workspace_presence']::regclass[] loop
    execute format('alter table %s enable row level security',t);
    execute format('alter table %s force row level security',t);
    execute format('revoke all on %s from public,qal_import,qal_app,qal_worker',t);
    execute format('grant select,insert on %s to qal_app',t);
    execute format('create policy active on %s as restrictive to qal_app using (qal.service_member(org_id))',t);
  end loop;
end $$;
create policy member_read on qal.workspace_presence for select to qal_app using (true);
create policy self_insert on qal.workspace_presence for insert to qal_app with check(user_id=qal.actor());
grant update(project_id,active_file,cursor_line,editing_patch,lease_id,joined_at,seen_at) on qal.workspace_presence to qal_app;
grant delete on qal.workspace_presence to qal_app;
create policy leave_or_expire on qal.workspace_presence for delete to qal_app
  using(user_id=qal.actor() or seen_at < now()-interval '45 seconds');
create policy self_update on qal.workspace_presence for update to qal_app using(user_id=qal.actor());

create policy member_read on qal.tenant_plugins for select to qal_app using(true);
create policy create_plugin on qal.tenant_plugins for insert to qal_app
  with check(created_by=qal.actor() and qal.has_role(org_id,array['owner','admin','operator']));
grant delete on qal.tenant_plugins,qal.tenant_webhooks to qal_app;
create policy admin_delete on qal.tenant_plugins for delete to qal_app using(qal.administers(org_id));
create policy admin_read on qal.tenant_webhooks for select to qal_app using(qal.administers(org_id));
create policy admin_create on qal.tenant_webhooks for insert to qal_app
  with check(qal.administers(org_id) and created_by=qal.actor());
create policy admin_delete on qal.tenant_webhooks for delete to qal_app using(qal.administers(org_id));
create policy admin_delivery on qal.webhook_deliveries to qal_app using(qal.administers(org_id));

create policy member_read on qal.council_runs for select to qal_app using(true);
create policy member_read on qal.council_turns for select to qal_app using(true);
create policy launch on qal.council_runs for insert to qal_app
  with check(created_by=qal.actor() and qal.has_role(org_id,array['owner','admin','operator'])
    and (project_id is null or workspace_id is null or exists(
      select from qal.projects p where p.id=council_runs.project_id and p.workspace_id=council_runs.workspace_id)));
create policy turn_write on qal.council_turns for insert to qal_app
  with check(exists(select from qal.council_runs c where c.id=council_turns.council_run_id and c.created_by=qal.actor()));
grant update(status,updated_at,completed_at) on qal.council_runs to qal_app;
create policy cancel on qal.council_runs for update to qal_app
  using(status in ('queued','running','awaiting_approval') and (created_by=qal.actor() or qal.administers(org_id)))
  with check(status='cancelled');

-- Serialize queue capacity decisions. A foreign workspace or project must never enter the queue.
create function qal.queue_guard() returns trigger language plpgsql set search_path=pg_catalog as $$
begin
  if not qal.service_member(new.org_id) or new.governance_tier<>1 or new.command not in ('compile','sim','inspect') or
    not exists(select from qal.workspaces w where w.org_id=new.org_id and w.id=new.workspace_id)
    or (new.project_id is not null and not exists(select from qal.projects p where p.id=new.project_id
      and p.workspace_id=new.workspace_id and p.org_id=new.org_id and not p.archived))
  then raise exception 'Queue scope denied'; end if;
  perform pg_advisory_xact_lock(hashtextextended('queue:'||new.org_id::text,0));
  if (select count(*) from qal.cli_job_queue where org_id=new.org_id and status in ('queued','running'))>=25
  then raise exception 'Queue capacity reached'; end if;
  return new;
end $$;
revoke all on function qal.queue_guard() from public;
create trigger guard_new_job before insert on qal.cli_job_queue for each row
  when (current_user='qal_app') execute function qal.queue_guard();

-- Explicit operator-managed bindings only. No inference from repository names supplied by clients.
create table qal.github_project_bindings (
  repository text primary key check(repository=lower(repository) and repository ~ '^[a-z0-9_.-]+/[a-z0-9_.-]+$'),
  org_id uuid not null, project_id uuid not null,
  foreign key(org_id,project_id) references qal.projects(org_id,id) on delete cascade
);
revoke all on qal.github_project_bindings from public,qal_app,qal_worker,qal_import;
create function qal.bound_github_project(repo text) returns table(id uuid,org_id uuid,workspace_id uuid,created_by uuid)
language sql stable security definer set search_path=pg_catalog as $$
  select p.id,p.org_id,p.workspace_id,p.created_by from qal.github_project_bindings b
  join qal.projects p on p.id=b.project_id and p.org_id=b.org_id
  join qal.organizations o on o.id=p.org_id
  join qal.organization_members m on m.org_id=p.org_id and m.user_id=p.created_by
  where b.repository=lower(repo) and not p.archived and not o.sso_enforced and m.role in ('owner','admin','operator')
$$;
revoke all on function qal.bound_github_project(text) from public;
grant execute on function qal.bound_github_project(text) to qal_app;

-- Only the HMAC-verified server callback uses this function. Never grant direct billing writes.
create table qal.billing_events (event_id text primary key,org_id uuid not null references qal.organizations(id),
  event_time bigint not null);
revoke all on qal.billing_events from public,qal_app,qal_worker,qal_import;
create function qal.apply_billing_event(tenant uuid,event_key text,stamp bigint,patch jsonb) returns boolean
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if qal.actor() is not null or event_key !~ '^evt_[a-zA-Z0-9]+$' or stamp<=0 or patch->>'billing_status'
    not in ('trialing','active','canceled','past_due','incomplete') then raise exception 'Invalid event'; end if;
  perform 1 from qal.organizations o where o.id=tenant and
    (o.stripe_customer_id is null or o.stripe_customer_id=patch->>'stripe_customer_id') for update;
  if not found then raise exception 'No matching account'; end if;
  if exists(select from qal.billing_events where org_id=tenant and event_time>stamp) then return false; end if;
  insert into qal.billing_events values(event_key,tenant,stamp) on conflict do nothing;
  if not found then return false; end if;
  update qal.organizations set billing_status=patch->>'billing_status',plan_tier=patch->>'plan_tier',
    monthly_shot_quota=(patch->>'monthly_shot_quota')::int, monthly_token_quota=(patch->>'monthly_token_quota')::int,
    stripe_customer_id=coalesce(patch->>'stripe_customer_id',stripe_customer_id),
    stripe_subscription_id=coalesce(patch->>'stripe_subscription_id',stripe_subscription_id),
    updated_at=now() where id=tenant;
  return true;
end $$;
revoke all on function qal.apply_billing_event(uuid,text,bigint,jsonb) from public;
grant execute on function qal.apply_billing_event(uuid,text,bigint,jsonb) to qal_app;
commit;
