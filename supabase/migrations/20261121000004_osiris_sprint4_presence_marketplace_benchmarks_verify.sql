-- =============================================================================
-- OSIRIS Quantum IDE — Sprint 4 Enterprise Collaboration, Marketplace,
-- Multi-QPU Benchmarks, Public Verification Proofs & SSO/Retention Governance
-- Hardened per Supabase security & Postgres RLS best practices.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. S4-01: Persistent Shared Copilot Sessions & Realtime Presence RLS
-- -----------------------------------------------------------------------------

create table if not exists public.copilot_sessions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  workspace_id uuid references public.workspaces (id) on delete cascade,
  project_id uuid references public.projects (id) on delete set null,
  title text not null default 'Untitled Copilot Session' check (char_length(title) between 1 and 200),
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_copilot_sessions_org on public.copilot_sessions (org_id, updated_at desc);

alter table public.copilot_sessions enable row level security;
revoke all on public.copilot_sessions from anon;
grant select, insert, update, delete on public.copilot_sessions to authenticated;

drop policy if exists copilot_sessions_select on public.copilot_sessions;
create policy copilot_sessions_select on public.copilot_sessions
  for select to authenticated
  using ((select public.is_org_member(org_id)));

drop policy if exists copilot_sessions_insert on public.copilot_sessions;
create policy copilot_sessions_insert on public.copilot_sessions
  for insert to authenticated
  with check (
    (select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member']))
    and (select auth.uid()) = created_by
  );

drop policy if exists copilot_sessions_update on public.copilot_sessions;
create policy copilot_sessions_update on public.copilot_sessions
  for update to authenticated
  using ((select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member'])))
  with check ((select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member'])));

drop policy if exists copilot_sessions_delete on public.copilot_sessions;
create policy copilot_sessions_delete on public.copilot_sessions
  for delete to authenticated
  using ((select public.has_org_role(org_id, array['owner', 'admin'])));

create table if not exists public.copilot_messages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  session_id uuid not null references public.copilot_sessions (id) on delete cascade,
  role text not null check (role in ('user', 'assistant', 'tool')),
  content text not null default '',
  tool_calls jsonb not null default '[]'::jsonb,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists idx_copilot_messages_session on public.copilot_messages (session_id, created_at asc);

alter table public.copilot_messages enable row level security;
revoke all on public.copilot_messages from anon;
grant select, insert on public.copilot_messages to authenticated;
revoke update, delete on public.copilot_messages from authenticated;

drop policy if exists copilot_messages_select on public.copilot_messages;
create policy copilot_messages_select on public.copilot_messages
  for select to authenticated
  using ((select public.is_org_member(org_id)));

drop policy if exists copilot_messages_insert on public.copilot_messages;
create policy copilot_messages_insert on public.copilot_messages
  for insert to authenticated
  with check (
    (select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member']))
    and (created_by is null or created_by = (select auth.uid()))
  );

-- Private Realtime Presence RLS policy (`workspace-presence:<org_id>:<project_id>`)
do $$
begin
  if exists (
    select 1
    from information_schema.tables
    where table_schema = 'realtime'
      and table_name = 'messages'
  ) then
    execute 'drop policy if exists realtime_workspace_presence_access on realtime.messages';
    execute $policy$
      create policy realtime_workspace_presence_access
        on realtime.messages
        for all
        to authenticated
        using (
          realtime.topic() like 'workspace-presence:%'
          and split_part(realtime.topic(), ':', 2) ~ '^[0-9a-f-]{36}$'
          and (select public.is_org_member(split_part(realtime.topic(), ':', 2)::uuid))
        )
        with check (
          realtime.topic() like 'workspace-presence:%'
          and split_part(realtime.topic(), ':', 2) ~ '^[0-9a-f-]{36}$'
          and (select public.is_org_member(split_part(realtime.topic(), ':', 2)::uuid))
        )
    $policy$;
  end if;
end
$$;

-- -----------------------------------------------------------------------------
-- 2. S4-02: Live Marketplace & Template Registry
-- -----------------------------------------------------------------------------

create table if not exists public.marketplace_packages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  project_id uuid references public.projects (id) on delete set null,
  slug text not null check (slug ~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$'),
  name text not null check (char_length(name) between 2 and 120),
  description text not null default '' check (char_length(description) <= 2000),
  category text not null default 'algorithms' check (
    category in ('fundamentals', 'algorithms', 'qec', 'chemistry', 'optimization', 'visualization')
  ),
  language text not null default 'dnalang' check (language in ('dnalang', 'openqasm3', 'python')),
  difficulty text not null default 'intermediate' check (
    difficulty in ('beginner', 'intermediate', 'advanced', 'expert')
  ),
  source_code text not null check (octet_length(source_code) <= 65536),
  tags jsonb not null default '[]'::jsonb,
  visibility text not null default 'org' check (visibility in ('org', 'public')),
  zenodo_doi text,
  verified_disposition_id uuid references public.verified_dispositions (id) on delete set null,
  is_verified boolean not null default false,
  fork_count integer not null default 0 check (fork_count >= 0),
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, slug)
);

create index if not exists idx_marketplace_visibility on public.marketplace_packages (visibility, updated_at desc);
create index if not exists idx_marketplace_org on public.marketplace_packages (org_id, updated_at desc);

alter table public.marketplace_packages enable row level security;
revoke all on public.marketplace_packages from anon;
grant select on public.marketplace_packages to anon;
grant select, insert, update, delete on public.marketplace_packages to authenticated;

drop policy if exists marketplace_public_select on public.marketplace_packages;
create policy marketplace_public_select on public.marketplace_packages
  for select to anon, authenticated
  using (visibility = 'public');

drop policy if exists marketplace_org_select on public.marketplace_packages;
create policy marketplace_org_select on public.marketplace_packages
  for select to authenticated
  using ((select public.is_org_member(org_id)));

drop policy if exists marketplace_insert on public.marketplace_packages;
create policy marketplace_insert on public.marketplace_packages
  for insert to authenticated
  with check (
    (select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member']))
    and (select auth.uid()) = created_by
  );

drop policy if exists marketplace_update on public.marketplace_packages;
create policy marketplace_update on public.marketplace_packages
  for update to authenticated
  using ((select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member'])))
  with check ((select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member'])));

drop policy if exists marketplace_delete on public.marketplace_packages;
create policy marketplace_delete on public.marketplace_packages
  for delete to authenticated
  using ((select public.has_org_role(org_id, array['owner', 'admin'])));

create or replace function public.increment_marketplace_fork(target_package_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required';
  end if;

  update public.marketplace_packages p
  set fork_count = p.fork_count + 1, updated_at = now()
  where p.id = target_package_id
    and (p.visibility = 'public' or public.is_org_member(p.org_id))
  returning p.fork_count into v_count;

  if not found then
    raise exception 'Package not found or access denied';
  end if;

  return v_count;
end;
$$;

revoke all on function public.increment_marketplace_fork(uuid) from public, anon;
grant execute on function public.increment_marketplace_fork(uuid) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. S4-03: Multi-QPU Benchmark Runs (Append-Only Ledger)
-- -----------------------------------------------------------------------------

create table if not exists public.benchmark_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  workspace_id uuid references public.workspaces (id) on delete set null,
  project_id uuid references public.projects (id) on delete set null,
  title text not null check (char_length(title) between 1 and 200),
  source_sha256 text not null check (source_sha256 ~ '^[0-9a-f]{64}$'),
  shots integer not null check (shots between 64 and 100000),
  backends jsonb not null default '[]'::jsonb,
  results jsonb not null default '[]'::jsonb,
  evidence_class text not null default 'SIMULATED' check (evidence_class in ('SIMULATED', 'MIXED_ESTIMATE')),
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now()
);

create index if not exists idx_benchmark_runs_org on public.benchmark_runs (org_id, created_at desc);

alter table public.benchmark_runs enable row level security;
revoke all on public.benchmark_runs from anon;
grant select, insert on public.benchmark_runs to authenticated;
revoke update, delete on public.benchmark_runs from authenticated;

drop policy if exists benchmark_runs_select on public.benchmark_runs;
create policy benchmark_runs_select on public.benchmark_runs
  for select to authenticated
  using ((select public.is_org_member(org_id)));

drop policy if exists benchmark_runs_insert on public.benchmark_runs;
create policy benchmark_runs_insert on public.benchmark_runs
  for insert to authenticated
  with check (
    (select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member']))
    and (select auth.uid()) = created_by
  );

-- -----------------------------------------------------------------------------
-- 4. S4-04: Public Cryptographic Proof Ledger (/verify/[dispositionId])
-- Explicitly opt-in sanitized public projection; keeps private org tables locked.
-- -----------------------------------------------------------------------------

create table if not exists public.public_verification_proofs (
  disposition_id uuid primary key,
  org_id uuid not null references public.organizations (id) on delete cascade,
  project_id uuid references public.projects (id) on delete set null,
  title text not null check (char_length(title) between 2 and 240),
  compiler_version text not null default 'dnalang-0.4',
  evidence_class text not null default 'SIMULATED' check (evidence_class in ('SIMULATED', 'HARDWARE_ATTESTED')),
  hardware boolean not null default false,
  verified_status text not null check (verified_status in ('VERIFIED', 'PREVIEW_COMPLETE', 'FAILED_PARITY')),
  input_sha256 text not null check (input_sha256 ~ '^[0-9a-f]{64}$'),
  output_sha256 text not null check (output_sha256 ~ '^[0-9a-f]{64}$'),
  verifier_signature text check (verifier_signature is null or verifier_signature ~ '^[0-9a-f]{64}$'),
  verifier_id text,
  zenodo_doi text,
  published_by uuid not null references auth.users (id),
  published_at timestamptz not null default now()
);

create index if not exists idx_public_proofs_org on public.public_verification_proofs (org_id, published_at desc);

alter table public.public_verification_proofs enable row level security;
revoke all on public.public_verification_proofs from anon;
grant select on public.public_verification_proofs to anon;
grant select, insert, delete on public.public_verification_proofs to authenticated;
revoke update on public.public_verification_proofs from authenticated;

drop policy if exists public_proofs_read on public.public_verification_proofs;
create policy public_proofs_read on public.public_verification_proofs
  for select to anon, authenticated
  using (true);

drop policy if exists public_proofs_insert on public.public_verification_proofs;
create policy public_proofs_insert on public.public_verification_proofs
  for insert to authenticated
  with check (
    (select public.has_org_role(org_id, array['owner', 'admin', 'operator']))
    and (select auth.uid()) = published_by
  );

drop policy if exists public_proofs_delete on public.public_verification_proofs;
create policy public_proofs_delete on public.public_verification_proofs
  for delete to authenticated
  using ((select public.has_org_role(org_id, array['owner', 'admin'])));

-- -----------------------------------------------------------------------------
-- 5. S4-05: Enterprise SAML/SSO & Data Retention Settings on Organizations
-- -----------------------------------------------------------------------------

alter table public.organizations
  add column if not exists sso_enforced boolean not null default false,
  add column if not exists sso_provider_domain text,
  add column if not exists sso_idp_metadata_url text,
  add column if not exists retention_days integer not null default 365
    check (retention_days between 30 and 3650);
