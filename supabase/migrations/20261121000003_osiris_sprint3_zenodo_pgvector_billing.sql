-- =============================================================================
-- OSIRIS Quantum IDE — Sprint 3 Schema:
--   - S3-02: Zenodo DOI columns on public.projects + immutable public.zenodo_depositions
--   - S3-04: pgvector tenant semantic memory (public.workspace_embeddings + match RPC)
--   - S3-05: Stripe billing columns on public.organizations
--   - S3-06: Immutable organization audit log export table (public.org_audit_logs)
-- Hardened per Supabase security & Postgres RLS best practices.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. S3-02: Project Source/DOI Metadata & Immutable Zenodo Deposition Ledger
-- -----------------------------------------------------------------------------

alter table public.projects
  add column if not exists source_code text not null default '',
  add column if not exists compiled_qasm text,
  add column if not exists zenodo_deposition_id text,
  add column if not exists zenodo_doi text,
  add column if not exists zenodo_environment text
    check (zenodo_environment is null or zenodo_environment in ('sandbox', 'production'));

create table if not exists public.zenodo_depositions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  disposition_id uuid references public.osiris_dispositions (id) on delete set null,
  verified_disposition_id uuid references public.verified_dispositions (id) on delete set null,
  deposition_id text not null,
  doi text,
  environment text not null check (environment in ('sandbox', 'production')),
  status text not null check (status in ('draft', 'published')),
  record_url text not null,
  manifest_sha256 text not null check (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  uploaded_files jsonb not null default '[]'::jsonb,
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now()
);

create index if not exists idx_zenodo_depositions_org_project
  on public.zenodo_depositions (org_id, project_id, created_at desc);

alter table public.zenodo_depositions enable row level security;

revoke all on public.zenodo_depositions from anon;
grant select, insert on public.zenodo_depositions to authenticated;
revoke update, delete on public.zenodo_depositions from authenticated;

drop policy if exists zenodo_depositions_select on public.zenodo_depositions;
create policy zenodo_depositions_select on public.zenodo_depositions
  for select to authenticated
  using ((select public.is_org_member(org_id)));

drop policy if exists zenodo_depositions_insert on public.zenodo_depositions;
create policy zenodo_depositions_insert on public.zenodo_depositions
  for insert to authenticated
  with check (
    (select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member']))
    and (select auth.uid()) = created_by
  );

-- -----------------------------------------------------------------------------
-- 2. S3-04: Tenant Semantic Memory (pgvector in extensions schema)
-- -----------------------------------------------------------------------------

create extension if not exists vector with schema extensions;

create table if not exists public.workspace_embeddings (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  workspace_id uuid references public.workspaces (id) on delete cascade,
  project_id uuid references public.projects (id) on delete set null,
  source_kind text not null check (source_kind in ('file', 'disposition', 'zenodo', 'run')),
  source_ref text not null check (char_length(source_ref) between 1 and 260),
  content_excerpt text not null check (char_length(content_excerpt) between 1 and 8000),
  content_sha256 text not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  embedding extensions.vector(1536) not null,
  metadata jsonb not null default '{}'::jsonb,
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, source_kind, source_ref)
);

create index if not exists idx_workspace_embeddings_org_kind
  on public.workspace_embeddings (org_id, source_kind);

create index if not exists idx_workspace_embeddings_hnsw
  on public.workspace_embeddings
  using hnsw (embedding extensions.vector_cosine_ops);

alter table public.workspace_embeddings enable row level security;

revoke all on public.workspace_embeddings from anon;
grant select, insert, update, delete on public.workspace_embeddings to authenticated;

drop policy if exists workspace_embeddings_select on public.workspace_embeddings;
create policy workspace_embeddings_select on public.workspace_embeddings
  for select to authenticated
  using ((select public.is_org_member(org_id)));

drop policy if exists workspace_embeddings_insert on public.workspace_embeddings;
create policy workspace_embeddings_insert on public.workspace_embeddings
  for insert to authenticated
  with check (
    (select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member']))
    and (select auth.uid()) = created_by
  );

drop policy if exists workspace_embeddings_update on public.workspace_embeddings;
create policy workspace_embeddings_update on public.workspace_embeddings
  for update to authenticated
  using ((select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member'])))
  with check ((select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member'])));

drop policy if exists workspace_embeddings_delete on public.workspace_embeddings;
create policy workspace_embeddings_delete on public.workspace_embeddings
  for delete to authenticated
  using ((select public.has_org_role(org_id, array['owner', 'admin'])));

create or replace function public.match_workspace_embeddings(
  target_org_id uuid,
  query_embedding extensions.vector(1536),
  match_count integer default 5,
  min_similarity double precision default 0.5
)
returns table (
  id uuid,
  source_kind text,
  source_ref text,
  content_excerpt text,
  metadata jsonb,
  similarity double precision
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(match_count, 5), 1), 25);
begin
  if (select auth.uid()) is null or not public.is_org_member(target_org_id) then
    raise exception 'Organization access denied';
  end if;

  return query
  select
    e.id,
    e.source_kind,
    e.source_ref,
    e.content_excerpt,
    e.metadata,
    (1 - (e.embedding operator(extensions.<=>) query_embedding))::double precision as similarity
  from public.workspace_embeddings e
  where e.org_id = target_org_id
    and (1 - (e.embedding operator(extensions.<=>) query_embedding)) >= coalesce(min_similarity, 0.5)
  order by e.embedding operator(extensions.<=>) query_embedding
  limit v_limit;
end;
$$;

revoke all on function public.match_workspace_embeddings(uuid, extensions.vector, integer, double precision) from public, anon;
grant execute on function public.match_workspace_embeddings(uuid, extensions.vector, integer, double precision) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. S3-05: Stripe Billing & Subscription Sync Columns on Organizations
-- -----------------------------------------------------------------------------

alter table public.organizations
  add column if not exists stripe_customer_id text unique,
  add column if not exists stripe_subscription_id text unique,
  add column if not exists billing_status text not null default 'active'
    check (billing_status in ('active', 'trialing', 'past_due', 'canceled', 'incomplete'));

-- -----------------------------------------------------------------------------
-- 4. S3-06: Immutable Organization Audit Log Table
-- -----------------------------------------------------------------------------

create table if not exists public.org_audit_logs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  actor_id uuid references auth.users (id) on delete set null,
  event_type text not null check (char_length(event_type) between 2 and 120),
  resource_type text not null check (char_length(resource_type) between 2 and 80),
  resource_id text,
  governance_tier smallint check (governance_tier is null or governance_tier in (1, 2, 3)),
  summary text not null default '',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_org_audit_logs_org_created
  on public.org_audit_logs (org_id, created_at desc);

alter table public.org_audit_logs enable row level security;

revoke all on public.org_audit_logs from anon;
grant select, insert on public.org_audit_logs to authenticated;
revoke update, delete on public.org_audit_logs from authenticated;

drop policy if exists org_audit_logs_select on public.org_audit_logs;
create policy org_audit_logs_select on public.org_audit_logs
  for select to authenticated
  using ((select public.has_org_role(org_id, array['owner', 'admin'])));

drop policy if exists org_audit_logs_insert on public.org_audit_logs;
create policy org_audit_logs_insert on public.org_audit_logs
  for insert to authenticated
  with check (
    (select public.is_org_member(org_id))
    and (actor_id is null or actor_id = (select auth.uid()))
  );
