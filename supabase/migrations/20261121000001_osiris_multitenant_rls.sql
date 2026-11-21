-- =============================================================================
-- OSIRIS Quantum IDE — Multi-Tenant Schema & Row-Level Security (Sprint 1 / S1-01)
-- Hardened per Supabase security & Postgres RLS best practices:
--   - Compatible with existing live `public.osiris_dispositions` schema
--   - Explicit `to authenticated` on all tenant policies
--   - Matching `using` + `with check` on all UPDATE policies (prevents org_id swap)
--   - `(select auth.uid())` scalar subquery caching in RLS predicates
--   - `revoke all ... from public` on SECURITY DEFINER helper functions
-- =============================================================================

create extension if not exists "pgcrypto";

-- -----------------------------------------------------------------------------
-- 1. Core Multi-Tenant Tables
-- -----------------------------------------------------------------------------

create table if not exists public.organizations (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$'),
  name text not null check (char_length(name) between 1 and 120),
  plan_tier text not null default 'research' check (plan_tier in ('research', 'pro', 'enterprise')),
  monthly_shot_quota integer not null default 50000 check (monthly_shot_quota >= 0),
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.organization_members (
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'admin', 'operator', 'member', 'viewer')),
  joined_at timestamptz not null default now(),
  primary key (org_id, user_id)
);

create index if not exists idx_org_members_user on public.organization_members (user_id, org_id);

create table if not exists public.workspaces (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  default_backend text not null default 'aer_simulator',
  sandbox_quota_mb integer not null default 512 check (sandbox_quota_mb between 64 and 8192),
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_workspaces_org on public.workspaces (org_id);

create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 160),
  description text not null default '',
  language text not null default 'dnalang' check (language in ('dnalang', 'openqasm3', 'python')),
  archived boolean not null default false,
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_projects_org_ws on public.projects (org_id, workspace_id);

create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 240),
  status text not null default 'todo' check (status in ('todo', 'doing', 'done', 'blocked', 'failed')),
  dag_spec jsonb not null default '{}'::jsonb,
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_tasks_org_project on public.tasks (org_id, project_id);

-- Immutable CLI execution ledger (append-only for authenticated tenants)
create table if not exists public.cli_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  project_id uuid references public.projects (id) on delete set null,
  task_id uuid references public.tasks (id) on delete set null,
  actor_id uuid not null references auth.users (id),
  command text not null,
  args jsonb not null default '[]'::jsonb,
  governance_tier smallint not null check (governance_tier in (1, 2, 3)),
  approved_by uuid references auth.users (id),
  exit_code integer,
  stdout_excerpt text not null default '',
  stderr_excerpt text not null default '',
  artifact_sha256 text check (artifact_sha256 is null or artifact_sha256 ~ '^[0-9a-f]{64}$'),
  evidence_class text not null default 'SIMULATED' check (evidence_class in ('SIMULATED', 'HARDWARE_SUBMITTED', 'REFUSED')),
  hardware boolean not null default false,
  shots_used integer not null default 0 check (shots_used >= 0),
  duration_ms integer check (duration_ms is null or duration_ms >= 0),
  created_at timestamptz not null default now()
);

create index if not exists idx_cli_runs_org_created on public.cli_runs (org_id, created_at desc);

-- Immutable governance disposition ledger (compatible with pre-existing `public.osiris_dispositions`)
create table if not exists public.osiris_dispositions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid references public.organizations (id) on delete cascade,
  project_id uuid not null,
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
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now()
);

-- Non-breaking evolution for projects where `public.osiris_dispositions` already exists
alter table public.osiris_dispositions
  add column if not exists org_id uuid references public.organizations (id) on delete cascade;

alter table public.osiris_dispositions
  add column if not exists created_by uuid references auth.users (id);

create index if not exists idx_dispositions_org_project
  on public.osiris_dispositions (org_id, project_id, created_at desc)
  where org_id is not null;

-- Per-tenant encrypted provider credentials (legacy table preserved alongside S2-01 vault)
create table if not exists public.tenant_api_keys (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  provider text not null check (provider in ('ibm_quantum', 'ionq', 'aws_braket', 'openai', 'anthropic')),
  label text not null check (char_length(label) between 1 and 80),
  ciphertext bytea not null,
  key_fingerprint text not null,
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

create index if not exists idx_tenant_api_keys_org on public.tenant_api_keys (org_id) where revoked_at is null;

-- -----------------------------------------------------------------------------
-- 2. SECURITY DEFINER Membership Helpers (avoids RLS recursion; anon revoked)
-- -----------------------------------------------------------------------------

create or replace function public.is_org_member(target_org_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.organization_members m
    where m.org_id = target_org_id
      and m.user_id = (select auth.uid())
  );
$$;

revoke all on function public.is_org_member(uuid) from public;
grant execute on function public.is_org_member(uuid) to authenticated, service_role;

create or replace function public.has_org_role(target_org_id uuid, allowed_roles text[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.organization_members m
    where m.org_id = target_org_id
      and m.user_id = (select auth.uid())
      and m.role = any(allowed_roles)
  );
$$;

revoke all on function public.has_org_role(uuid, text[]) from public;
grant execute on function public.has_org_role(uuid, text[]) to authenticated, service_role;

-- Automatically enroll creator as organization owner on creation
create or replace function public.handle_new_organization()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.organization_members (org_id, user_id, role)
  values (new.id, new.created_by, 'owner')
  on conflict (org_id, user_id) do nothing;
  return new;
end;
$$;

revoke all on function public.handle_new_organization() from public, anon, authenticated;

drop trigger if exists trg_org_auto_owner on public.organizations;
create trigger trg_org_auto_owner
after insert on public.organizations
for each row execute function public.handle_new_organization();

-- -----------------------------------------------------------------------------
-- 3. Enable Row-Level Security & Least-Privilege Grants on ALL 8 Tenant Tables
-- -----------------------------------------------------------------------------

alter table public.organizations        enable row level security;
alter table public.organization_members enable row level security;
alter table public.workspaces           enable row level security;
alter table public.projects             enable row level security;
alter table public.tasks                enable row level security;
alter table public.cli_runs             enable row level security;
alter table public.osiris_dispositions  enable row level security;
alter table public.tenant_api_keys      enable row level security;

-- Least-privilege table grants for authenticated Data API access (anon gets none)
revoke all on public.organizations, public.organization_members, public.workspaces,
  public.projects, public.tasks, public.cli_runs, public.tenant_api_keys from anon;
grant select, insert, update on public.organizations to authenticated;
grant select, insert, update, delete on public.organization_members, public.workspaces,
  public.projects, public.tasks, public.tenant_api_keys to authenticated;
grant select, insert on public.cli_runs to authenticated;
revoke update, delete on public.cli_runs from authenticated;

-- Organizations
drop policy if exists orgs_select on public.organizations;
create policy orgs_select on public.organizations
  for select to authenticated
  using ((select public.is_org_member(id)));

drop policy if exists orgs_insert on public.organizations;
create policy orgs_insert on public.organizations
  for insert to authenticated
  with check ((select auth.uid()) = created_by);

drop policy if exists orgs_update on public.organizations;
create policy orgs_update on public.organizations
  for update to authenticated
  using ((select public.has_org_role(id, array['owner', 'admin'])))
  with check ((select public.has_org_role(id, array['owner', 'admin'])));

-- Organization members
drop policy if exists members_select on public.organization_members;
create policy members_select on public.organization_members
  for select to authenticated
  using ((select public.is_org_member(org_id)));

drop policy if exists members_manage on public.organization_members;
create policy members_manage on public.organization_members
  for all to authenticated
  using ((select public.has_org_role(org_id, array['owner', 'admin'])))
  with check ((select public.has_org_role(org_id, array['owner', 'admin'])));

-- Workspaces
drop policy if exists workspaces_select on public.workspaces;
create policy workspaces_select on public.workspaces
  for select to authenticated
  using ((select public.is_org_member(org_id)));

drop policy if exists workspaces_write on public.workspaces;
create policy workspaces_write on public.workspaces
  for insert to authenticated
  with check (
    (select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member']))
    and (select auth.uid()) = created_by
  );

drop policy if exists workspaces_update on public.workspaces;
create policy workspaces_update on public.workspaces
  for update to authenticated
  using ((select public.has_org_role(org_id, array['owner', 'admin', 'operator'])))
  with check ((select public.has_org_role(org_id, array['owner', 'admin', 'operator'])));

drop policy if exists workspaces_delete on public.workspaces;
create policy workspaces_delete on public.workspaces
  for delete to authenticated
  using ((select public.has_org_role(org_id, array['owner', 'admin'])));

-- Projects
drop policy if exists projects_select on public.projects;
create policy projects_select on public.projects
  for select to authenticated
  using ((select public.is_org_member(org_id)));

drop policy if exists projects_insert on public.projects;
create policy projects_insert on public.projects
  for insert to authenticated
  with check (
    (select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member']))
    and (select auth.uid()) = created_by
  );

drop policy if exists projects_update on public.projects;
create policy projects_update on public.projects
  for update to authenticated
  using ((select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member'])))
  with check ((select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member'])));

drop policy if exists projects_delete on public.projects;
create policy projects_delete on public.projects
  for delete to authenticated
  using ((select public.has_org_role(org_id, array['owner', 'admin'])));

-- Tasks
drop policy if exists tasks_select on public.tasks;
create policy tasks_select on public.tasks
  for select to authenticated
  using ((select public.is_org_member(org_id)));

drop policy if exists tasks_insert on public.tasks;
create policy tasks_insert on public.tasks
  for insert to authenticated
  with check (
    (select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member']))
    and (select auth.uid()) = created_by
  );

drop policy if exists tasks_update on public.tasks;
create policy tasks_update on public.tasks
  for update to authenticated
  using ((select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member'])))
  with check ((select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member'])));

-- CLI Runs (append-only evidence ledger: NO update/delete policies for authenticated users)
drop policy if exists cli_runs_select on public.cli_runs;
create policy cli_runs_select on public.cli_runs
  for select to authenticated
  using ((select public.is_org_member(org_id)));

drop policy if exists cli_runs_insert on public.cli_runs;
create policy cli_runs_insert on public.cli_runs
  for insert to authenticated
  with check (
    (select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member']))
    and (select auth.uid()) = actor_id
  );

-- Dispositions (append-only audit ledger: NO update/delete policies; preserves legacy rows)
drop policy if exists dispositions_select on public.osiris_dispositions;
create policy dispositions_select on public.osiris_dispositions
  for select to authenticated
  using (org_id is not null and (select public.is_org_member(org_id)));

drop policy if exists dispositions_insert on public.osiris_dispositions;
create policy dispositions_insert on public.osiris_dispositions
  for insert to authenticated
  with check (
    org_id is not null
    and (select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member']))
    and (select auth.uid()) = created_by
  );

-- Tenant API Keys (owner/admin only)
drop policy if exists api_keys_admin on public.tenant_api_keys;
create policy api_keys_admin on public.tenant_api_keys
  for all to authenticated
  using ((select public.has_org_role(org_id, array['owner', 'admin'])))
  with check ((select public.has_org_role(org_id, array['owner', 'admin'])));

-- -----------------------------------------------------------------------------
-- 4. Supabase Realtime Publication & Private Broadcast Channel RLS
-- -----------------------------------------------------------------------------

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'cli_runs'
  ) then
    alter publication supabase_realtime add table public.cli_runs;
  end if;
end
$$;

-- Restrict private broadcast channels (`cli-stream:<org_id>:<run_id>`) to verified org members.
do $$
begin
  if exists (
    select 1
    from information_schema.tables
    where table_schema = 'realtime'
      and table_name = 'messages'
  ) then
    execute 'drop policy if exists realtime_org_channel_access on realtime.messages';
    execute $policy$
      create policy realtime_org_channel_access
        on realtime.messages
        for all
        to authenticated
        using (
          realtime.topic() like 'cli-stream:%'
          and split_part(realtime.topic(), ':', 2) ~ '^[0-9a-f-]{36}$'
          and (select public.is_org_member(split_part(realtime.topic(), ':', 2)::uuid))
        )
        with check (
          realtime.topic() like 'cli-stream:%'
          and split_part(realtime.topic(), ':', 2) ~ '^[0-9a-f-]{36}$'
          and (select public.is_org_member(split_part(realtime.topic(), ':', 2)::uuid))
        )
    $policy$;
  end if;
end
$$;
