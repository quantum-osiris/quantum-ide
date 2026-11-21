-- =============================================================================
-- OSIRIS Quantum IDE — Sprint 2 Schema: BYOK/OAuth Vault, Atomic Quota Ledger,
-- Single-Use Approval Replay Guard, Independent Verifier Ledger & Sync Blobs
-- Hardened per Supabase security & Postgres RLS best practices.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. S2-01: Encrypted BYOK & OAuth Tenant Provider Secrets
-- -----------------------------------------------------------------------------

create table if not exists public.tenant_provider_secrets (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  provider text not null check (
    provider in ('github', 'zenodo', 'ibm_quantum', 'ionq', 'aws_braket', 'openai', 'anthropic')
  ),
  auth_kind text not null default 'oauth' check (auth_kind in ('oauth', 'api_key')),
  label text not null default '',
  encrypted_access_token text not null,
  encrypted_refresh_token text,
  key_fingerprint text not null default '',
  scopes text,
  expires_at timestamptz,
  connected_by uuid not null references auth.users (id) on delete restrict,
  updated_at timestamptz not null default now(),
  revoked_at timestamptz,
  unique (org_id, provider)
);

create index if not exists idx_provider_secrets_org_active
  on public.tenant_provider_secrets (org_id, provider)
  where revoked_at is null;

create index if not exists idx_provider_secrets_refresh_due
  on public.tenant_provider_secrets (expires_at)
  where auth_kind = 'oauth' and encrypted_refresh_token is not null and revoked_at is null;

alter table public.tenant_provider_secrets enable row level security;

revoke all on public.tenant_provider_secrets from anon;
grant select, insert, update, delete on public.tenant_provider_secrets to authenticated;

drop policy if exists provider_secrets_admin_all on public.tenant_provider_secrets;
create policy provider_secrets_admin_all on public.tenant_provider_secrets
  for all to authenticated
  using ((select public.has_org_role(org_id, array['owner', 'admin'])))
  with check ((select public.has_org_role(org_id, array['owner', 'admin'])));

-- Allow org members to read active OAuth/research tokens server-side under RLS
-- (application API routes never serialize encrypted_* columns to browsers).
drop policy if exists provider_secrets_member_select on public.tenant_provider_secrets;
create policy provider_secrets_member_select on public.tenant_provider_secrets
  for select to authenticated
  using ((select public.is_org_member(org_id)) and revoked_at is null);

-- -----------------------------------------------------------------------------
-- 2. S2-03: Single-Use Approval Token Replay Ledger
-- -----------------------------------------------------------------------------

create table if not exists public.approval_tokens_used (
  jti uuid primary key,
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  command text not null,
  args_hash text not null check (args_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  consumed_at timestamptz not null default now()
);

create index if not exists idx_approval_tokens_org on public.approval_tokens_used (org_id, consumed_at desc);

alter table public.approval_tokens_used enable row level security;

revoke all on public.approval_tokens_used from anon;
grant select, insert on public.approval_tokens_used to authenticated;
revoke update, delete on public.approval_tokens_used from authenticated;

drop policy if exists approval_tokens_select on public.approval_tokens_used;
create policy approval_tokens_select on public.approval_tokens_used
  for select to authenticated
  using ((select public.is_org_member(org_id)));

drop policy if exists approval_tokens_insert on public.approval_tokens_used;
create policy approval_tokens_insert on public.approval_tokens_used
  for insert to authenticated
  with check (
    (select public.is_org_member(org_id))
    and (select auth.uid()) = user_id
  );

-- -----------------------------------------------------------------------------
-- 3. S2-04: Independent Verifier Worker Ledger (VERIFIED status via service_role)
-- -----------------------------------------------------------------------------

create table if not exists public.verified_dispositions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  cli_run_id uuid references public.cli_runs (id) on delete set null,
  disposition_id uuid references public.osiris_dispositions (id) on delete set null,
  source_status text not null default 'PREVIEW_COMPLETE',
  verified_status text not null check (verified_status in ('VERIFIED', 'FAILED_PARITY')),
  input_sha256 text not null check (input_sha256 ~ '^[0-9a-f]{64}$'),
  output_sha256 text not null check (output_sha256 ~ '^[0-9a-f]{64}$'),
  verifier_signature text not null check (verifier_signature ~ '^[0-9a-f]{64}$'),
  verifier_id text not null,
  verified_at timestamptz not null default now(),
  unique (cli_run_id)
);

create index if not exists idx_verified_dispositions_org on public.verified_dispositions (org_id, verified_at desc);

alter table public.verified_dispositions enable row level security;

-- Authenticated tenants may ONLY read verified outcomes; ONLY out-of-band service_role writes.
revoke all on public.verified_dispositions from anon;
grant select on public.verified_dispositions to authenticated;
revoke insert, update, delete on public.verified_dispositions from authenticated;

drop policy if exists verified_dispositions_select on public.verified_dispositions;
create policy verified_dispositions_select on public.verified_dispositions
  for select to authenticated
  using ((select public.is_org_member(org_id)));

-- -----------------------------------------------------------------------------
-- 4. S2-05: Atomic Usage Metering & Quota Enforcement
-- -----------------------------------------------------------------------------

alter table public.organizations
  add column if not exists monthly_token_quota integer not null default 500000
  check (monthly_token_quota >= 0);

create table if not exists public.org_usage_ledger (
  org_id uuid not null references public.organizations (id) on delete cascade,
  period_month date not null,
  shots_used bigint not null default 0 check (shots_used >= 0),
  cpu_ms_used bigint not null default 0 check (cpu_ms_used >= 0),
  tokens_used bigint not null default 0 check (tokens_used >= 0),
  requests_count integer not null default 0 check (requests_count >= 0),
  updated_at timestamptz not null default now(),
  primary key (org_id, period_month)
);

alter table public.org_usage_ledger enable row level security;

revoke all on public.org_usage_ledger from anon;
grant select on public.org_usage_ledger to authenticated;
revoke insert, update, delete on public.org_usage_ledger from authenticated;

drop policy if exists usage_ledger_select on public.org_usage_ledger;
create policy usage_ledger_select on public.org_usage_ledger
  for select to authenticated
  using ((select public.is_org_member(org_id)));

create or replace function public.consume_org_quota(
  target_org_id uuid,
  add_shots integer default 0,
  add_cpu_ms integer default 0,
  add_tokens integer default 0
)
returns table (
  allowed boolean,
  shots_used bigint,
  monthly_shot_quota integer,
  tokens_used bigint,
  monthly_token_quota integer,
  cpu_ms_used bigint
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_month date := date_trunc('month', now() at time zone 'utc')::date;
  v_shot_quota integer;
  v_token_quota integer;
  v_shots bigint;
  v_tokens bigint;
  v_cpu bigint;
begin
  if (select auth.uid()) is null or not public.is_org_member(target_org_id) then
    raise exception 'Organization access denied';
  end if;

  if add_shots < 0 or add_cpu_ms < 0 or add_tokens < 0 then
    raise exception 'Quota deltas must be non-negative';
  end if;

  select o.monthly_shot_quota, o.monthly_token_quota
    into v_shot_quota, v_token_quota
  from public.organizations o
  where o.id = target_org_id
  for share;

  if not found then
    raise exception 'Organization not found';
  end if;

  insert into public.org_usage_ledger (org_id, period_month)
  values (target_org_id, v_month)
  on conflict (org_id, period_month) do nothing;

  select l.shots_used, l.tokens_used, l.cpu_ms_used
    into v_shots, v_tokens, v_cpu
  from public.org_usage_ledger l
  where l.org_id = target_org_id and l.period_month = v_month
  for update;

  if (v_shots + add_shots > v_shot_quota) or (v_tokens + add_tokens > v_token_quota) then
    return query select false, v_shots, v_shot_quota, v_tokens, v_token_quota, v_cpu;
    return;
  end if;

  update public.org_usage_ledger l
  set
    shots_used = l.shots_used + add_shots,
    cpu_ms_used = l.cpu_ms_used + add_cpu_ms,
    tokens_used = l.tokens_used + add_tokens,
    requests_count = l.requests_count + 1,
    updated_at = now()
  where l.org_id = target_org_id and l.period_month = v_month
  returning l.shots_used, l.tokens_used, l.cpu_ms_used
    into v_shots, v_tokens, v_cpu;

  return query select true, v_shots, v_shot_quota, v_tokens, v_token_quota, v_cpu;
end;
$$;

revoke all on function public.consume_org_quota(uuid, integer, integer, integer) from public;
grant execute on function public.consume_org_quota(uuid, integer, integer, integer) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 5. S2-06: Workspace File Sync & Git Revision Metadata
-- -----------------------------------------------------------------------------

create table if not exists public.workspace_sync_blobs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  file_path text not null check (char_length(file_path) between 1 and 240),
  content_sha256 text not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  storage_object_path text not null,
  git_branch text not null default 'main',
  commit_sha text,
  updated_by uuid not null references auth.users (id),
  updated_at timestamptz not null default now(),
  unique (org_id, workspace_id, file_path)
);

create index if not exists idx_workspace_sync_blobs_ws on public.workspace_sync_blobs (org_id, workspace_id);

alter table public.workspace_sync_blobs enable row level security;

revoke all on public.workspace_sync_blobs from anon;
grant select, insert, update, delete on public.workspace_sync_blobs to authenticated;

drop policy if exists workspace_sync_select on public.workspace_sync_blobs;
create policy workspace_sync_select on public.workspace_sync_blobs
  for select to authenticated
  using ((select public.is_org_member(org_id)));

drop policy if exists workspace_sync_write on public.workspace_sync_blobs;
create policy workspace_sync_write on public.workspace_sync_blobs
  for all to authenticated
  using ((select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member'])))
  with check (
    (select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member']))
    and (select auth.uid()) = updated_by
  );
