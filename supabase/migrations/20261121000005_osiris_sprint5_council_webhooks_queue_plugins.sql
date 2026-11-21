-- =============================================================================
-- OSIRIS Quantum IDE — Sprint 5 Autonomous Multi-Agent Council, GitHub PR CI,
-- HMAC Tenant Webhooks, Distributed CLI Queue & Sandboxed Plugin Registry
-- Hardened per Supabase security & Postgres RLS best practices.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. S5-01: GitHub Repository Binding on Projects for PR Quantum CI Bot
-- -----------------------------------------------------------------------------

alter table public.projects
  add column if not exists github_repo_full_name text;

create index if not exists idx_projects_github_repo
  on public.projects (github_repo_full_name)
  where github_repo_full_name is not null;

-- -----------------------------------------------------------------------------
-- 2. S5-02: Autonomous Multi-Agent Council Runs & Turns (AURA / AIDEN / IRIS)
-- -----------------------------------------------------------------------------

create table if not exists public.council_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  workspace_id uuid references public.workspaces (id) on delete set null,
  project_id uuid references public.projects (id) on delete set null,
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
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);

create index if not exists idx_council_runs_org on public.council_runs (org_id, created_at desc);

alter table public.council_runs enable row level security;
revoke all on public.council_runs from anon;
grant select, insert, update on public.council_runs to authenticated;
revoke delete on public.council_runs from authenticated;

drop policy if exists council_runs_select on public.council_runs;
create policy council_runs_select on public.council_runs
  for select to authenticated
  using ((select public.is_org_member(org_id)));

drop policy if exists council_runs_insert on public.council_runs;
create policy council_runs_insert on public.council_runs
  for insert to authenticated
  with check (
    (select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member']))
    and (select auth.uid()) = created_by
  );

drop policy if exists council_runs_update on public.council_runs;
create policy council_runs_update on public.council_runs
  for update to authenticated
  using ((select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member'])))
  with check ((select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member'])));

create table if not exists public.council_turns (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  council_run_id uuid not null references public.council_runs (id) on delete cascade,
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

create index if not exists idx_council_turns_run on public.council_turns (council_run_id, turn_index asc);

alter table public.council_turns enable row level security;
revoke all on public.council_turns from anon;
grant select, insert on public.council_turns to authenticated;
revoke update, delete on public.council_turns from authenticated;

drop policy if exists council_turns_select on public.council_turns;
create policy council_turns_select on public.council_turns
  for select to authenticated
  using ((select public.is_org_member(org_id)));

drop policy if exists council_turns_insert on public.council_turns;
create policy council_turns_insert on public.council_turns
  for insert to authenticated
  with check ((select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member'])));

-- Private Realtime Broadcast RLS policy (`council-stream:<org_id>:<council_run_id>`)
do $$
begin
  if exists (
    select 1
    from information_schema.tables
    where table_schema = 'realtime'
      and table_name = 'messages'
  ) then
    execute 'drop policy if exists realtime_council_stream_access on realtime.messages';
    execute $policy$
      create policy realtime_council_stream_access
        on realtime.messages
        for all
        to authenticated
        using (
          realtime.topic() like 'council-stream:%'
          and split_part(realtime.topic(), ':', 2) ~ '^[0-9a-f-]{36}$'
          and (select public.is_org_member(split_part(realtime.topic(), ':', 2)::uuid))
        )
        with check (
          realtime.topic() like 'council-stream:%'
          and split_part(realtime.topic(), ':', 2) ~ '^[0-9a-f-]{36}$'
          and (select public.is_org_member(split_part(realtime.topic(), ':', 2)::uuid))
        )
    $policy$;
  end if;
end
$$;

-- -----------------------------------------------------------------------------
-- 3. S5-03: Tenant Webhooks & HMAC-Signed Event Delivery Ledger
-- -----------------------------------------------------------------------------

create table if not exists public.tenant_webhooks (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  label text not null check (char_length(label) between 2 and 120),
  target_url text not null check (target_url ~ '^https://'),
  encrypted_signing_secret text not null,
  secret_fingerprint text not null default '',
  events text[] not null default array['cli_run.completed', 'disposition.verified']::text[],
  active boolean not null default true,
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_tenant_webhooks_org on public.tenant_webhooks (org_id) where active = true;

alter table public.tenant_webhooks enable row level security;
revoke all on public.tenant_webhooks from anon;
grant select, insert, update, delete on public.tenant_webhooks to authenticated;

drop policy if exists tenant_webhooks_admin_all on public.tenant_webhooks;
create policy tenant_webhooks_admin_all on public.tenant_webhooks
  for all to authenticated
  using ((select public.has_org_role(org_id, array['owner', 'admin'])))
  with check ((select public.has_org_role(org_id, array['owner', 'admin'])));

create table if not exists public.webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  webhook_id uuid not null references public.tenant_webhooks (id) on delete cascade,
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

create index if not exists idx_webhook_deliveries_org on public.webhook_deliveries (org_id, created_at desc);

alter table public.webhook_deliveries enable row level security;
revoke all on public.webhook_deliveries from anon;
grant select, insert on public.webhook_deliveries to authenticated;
revoke update, delete on public.webhook_deliveries from authenticated;

drop policy if exists webhook_deliveries_select on public.webhook_deliveries;
create policy webhook_deliveries_select on public.webhook_deliveries
  for select to authenticated
  using ((select public.has_org_role(org_id, array['owner', 'admin'])));

drop policy if exists webhook_deliveries_insert on public.webhook_deliveries;
create policy webhook_deliveries_insert on public.webhook_deliveries
  for insert to authenticated
  with check ((select public.has_org_role(org_id, array['owner', 'admin'])));

-- -----------------------------------------------------------------------------
-- 4. S5-04: Distributed osiris-cli Worker Queue & Concurrency-Capped Claim RPC
-- -----------------------------------------------------------------------------

create table if not exists public.cli_job_queue (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  project_id uuid references public.projects (id) on delete set null,
  command text not null,
  args jsonb not null default '[]'::jsonb,
  governance_tier smallint not null check (governance_tier in (1, 2, 3)),
  plugin_slug text,
  status text not null default 'queued' check (
    status in ('queued', 'running', 'completed', 'failed', 'cancelled', 'dead_letter')
  ),
  max_attempts integer not null default 3 check (max_attempts between 1 and 5),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  worker_id text,
  exit_code integer,
  stdout_excerpt text not null default '',
  stderr_excerpt text not null default '',
  artifact_sha256 text check (artifact_sha256 is null or artifact_sha256 ~ '^[0-9a-f]{64}$'),
  error_message text,
  requested_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz
);

create index if not exists idx_cli_job_queue_pending
  on public.cli_job_queue (status, created_at asc)
  where status in ('queued', 'running');
create index if not exists idx_cli_job_queue_org on public.cli_job_queue (org_id, created_at desc);

alter table public.cli_job_queue enable row level security;
revoke all on public.cli_job_queue from anon;
grant select, insert, update on public.cli_job_queue to authenticated;
revoke delete on public.cli_job_queue from authenticated;

drop policy if exists cli_job_queue_select on public.cli_job_queue;
create policy cli_job_queue_select on public.cli_job_queue
  for select to authenticated
  using ((select public.is_org_member(org_id)));

drop policy if exists cli_job_queue_insert on public.cli_job_queue;
create policy cli_job_queue_insert on public.cli_job_queue
  for insert to authenticated
  with check (
    (select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member']))
    and (select auth.uid()) = requested_by
  );

drop policy if exists cli_job_queue_update on public.cli_job_queue;
create policy cli_job_queue_update on public.cli_job_queue
  for update to authenticated
  using ((select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member'])))
  with check ((select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member'])));

create or replace function public.claim_next_cli_job(
  p_worker_id text,
  p_max_org_concurrency integer default 4
)
returns setof public.cli_job_queue
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job_id uuid;
begin
  select q.id
  into v_job_id
  from public.cli_job_queue q
  where q.status = 'queued'
    and q.attempt_count < q.max_attempts
    and (
      select count(*)
      from public.cli_job_queue r
      where r.org_id = q.org_id
        and r.status = 'running'
    ) < greatest(1, least(p_max_org_concurrency, 16))
  order by q.created_at asc
  for update skip locked
  limit 1;

  if v_job_id is null then
    return;
  end if;

  return query
  update public.cli_job_queue
  set status = 'running',
      worker_id = p_worker_id,
      attempt_count = attempt_count + 1,
      started_at = now()
  where id = v_job_id
  returning *;
end;
$$;

revoke all on function public.claim_next_cli_job(text, integer) from public, anon, authenticated;
grant execute on function public.claim_next_cli_job(text, integer) to service_role;

-- -----------------------------------------------------------------------------
-- 5. S5-05: Tenant Plugin Registry (Custom QEC Decoders & Transpiler Passes)
-- -----------------------------------------------------------------------------

create table if not exists public.tenant_plugins (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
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
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, slug, version)
);

create index if not exists idx_tenant_plugins_org on public.tenant_plugins (org_id, slug) where enabled = true;

alter table public.tenant_plugins enable row level security;
revoke all on public.tenant_plugins from anon;
grant select, insert, update, delete on public.tenant_plugins to authenticated;

drop policy if exists tenant_plugins_select on public.tenant_plugins;
create policy tenant_plugins_select on public.tenant_plugins
  for select to authenticated
  using ((select public.is_org_member(org_id)));

drop policy if exists tenant_plugins_manage on public.tenant_plugins;
create policy tenant_plugins_manage on public.tenant_plugins
  for all to authenticated
  using ((select public.has_org_role(org_id, array['owner', 'admin', 'operator'])))
  with check (
    (select public.has_org_role(org_id, array['owner', 'admin', 'operator']))
    and (select auth.uid()) = created_by
  );
