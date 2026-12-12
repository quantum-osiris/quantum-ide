-- =============================================================================
-- OSIRIS Quantum Agent Lab — First Product Milestone
-- Migration: 001_neon_research_projects.sql
-- Target Database: Neon Lakebase Postgres (`NEON_DATABASE_URL` / pooled `DATABASE_URL`)
-- Driver: `@neondatabase/serverless` (HTTP SQL / pooled serverless driver)
--
-- Architecture & Coexistence Notes:
--   1. Stored under `db/migrations/` (separate from `supabase/migrations/`) so
--      Supabase Auth (`@supabase/ssr`), BYOK encrypted provider vault
--      (`public.tenant_provider_secrets`), and Supabase CLI migration history
--      remain 100% intact and drift-free.
--   2. Authorization is enforced server-side in Next.js Route Handlers after
--      verifying the caller's session and `org_id` membership; every query
--      additionally filters on `org_id` as defense in depth.
--   3. BYOK model references in `research_projects.byok_model_config` store ONLY
--      credential reference IDs and masked key fingerprints (`provider:lenN:sha256_8`),
--      never raw API keys or OAuth tokens (`chk_research_projects_byok_ref_only`).
--   4. Execution provenance is enforced at the schema boundary:
--      `execution_class != 'PHYSICAL_QPU'` strictly implies `hardware = false`
--      (`chk_project_runs_hardware_provenance`).
-- =============================================================================

begin;

create extension if not exists "pgcrypto";

-- -----------------------------------------------------------------------------
-- 1. Searchable Research Projects (`research_projects`)
-- -----------------------------------------------------------------------------

create table if not exists research_projects (
  project_id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  workspace_id uuid,
  slug text not null check (slug ~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$'),
  title text not null check (char_length(title) between 1 and 200),
  summary text not null default '' check (char_length(summary) <= 4000),
  campaign_code text check (campaign_code is null or char_length(campaign_code) between 1 and 120),
  zenodo_doi text check (zenodo_doi is null or zenodo_doi ~ '^10\.[0-9]{4,9}/[-._;()/:A-Za-z0-9]+$'),
  github_repo text check (github_repo is null or github_repo ~ '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'),
  github_branch text not null default 'main' check (char_length(github_branch) between 1 and 120),
  pinned_git_revision text check (pinned_git_revision is null or pinned_git_revision ~ '^[0-9a-f]{7,64}$'),
  byok_model_config jsonb not null default '{}'::jsonb,
  created_by text not null check (char_length(created_by) between 1 and 128),
  archived boolean not null default false,
  search_tsv tsvector generated always as (
    to_tsvector(
      'english',
      coalesce(title, '') || ' ' ||
      coalesce(summary, '') || ' ' ||
      coalesce(campaign_code, '') || ' ' ||
      coalesce(github_repo, '')
    )
  ) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, slug),
  constraint chk_research_projects_byok_ref_only check (
    jsonb_typeof(byok_model_config) = 'object'
    and not (
      byok_model_config ?| array[
        'apiKey',
        'api_key',
        'secret',
        'secretKey',
        'secret_key',
        'token',
        'accessToken',
        'access_token',
        'refreshToken',
        'refresh_token',
        'encrypted_access_token',
        'encrypted_refresh_token',
        'password',
        'privateKey',
        'private_key'
      ]
    )
  )
);

create index if not exists idx_research_projects_org_updated
  on research_projects (org_id, updated_at desc)
  where archived = false;

create index if not exists idx_research_projects_search
  on research_projects using gin (search_tsv);

create index if not exists idx_research_projects_doi
  on research_projects (zenodo_doi)
  where zenodo_doi is not null;

create index if not exists idx_research_projects_campaign
  on research_projects (campaign_code)
  where campaign_code is not null;

-- -----------------------------------------------------------------------------
-- 2. Tracked Project Runs & Provenance Index (`project_runs`)
-- -----------------------------------------------------------------------------

create table if not exists project_runs (
  run_id uuid primary key default gen_random_uuid(),
  project_id uuid not null references research_projects (project_id) on delete cascade,
  org_id uuid not null,
  git_revision text check (git_revision is null or git_revision ~ '^[0-9a-f]{7,64}$'),
  circuit_lcid text not null check (char_length(circuit_lcid) between 4 and 160),
  circuit_pcid text not null check (char_length(circuit_pcid) between 4 and 160),
  qpy_sha256 text check (qpy_sha256 is null or qpy_sha256 ~ '^[0-9a-f]{64}$'),
  source_sha256 text not null check (source_sha256 ~ '^[0-9a-f]{64}$'),
  qasm_sha256 text not null check (qasm_sha256 ~ '^[0-9a-f]{64}$'),
  backend_name text not null check (char_length(backend_name) between 1 and 120),
  execution_class text not null check (
    execution_class in (
      'EDGE_MOBILE',
      'CLASSICAL_SIMULATOR',
      'HARDWARE_EMULATOR',
      'PHYSICAL_QPU'
    )
  ),
  evidence_class text not null default 'SIMULATED' check (
    evidence_class in (
      'SIMULATED',
      'MODELED',
      'ESTIMATED',
      'HARDWARE_VERIFIED'
    )
  ),
  hardware boolean not null default false,
  shots integer not null check (shots between 1 and 1000000),
  seed bigint check (seed is null or seed >= 0),
  receipt_id text not null check (char_length(receipt_id) between 8 and 128),
  receipt_jcs_sha256 text not null check (receipt_jcs_sha256 ~ '^[0-9a-f]{64}$'),
  raw_artifact_sha256 text not null check (raw_artifact_sha256 ~ '^[0-9a-f]{64}$'),
  campaign_code text check (campaign_code is null or char_length(campaign_code) between 1 and 120),
  zenodo_doi text check (zenodo_doi is null or zenodo_doi ~ '^10\.[0-9]{4,9}/[-._;()/:A-Za-z0-9]+$'),
  metrics_summary jsonb not null default '{}'::jsonb check (jsonb_typeof(metrics_summary) = 'object'),
  recorded_by text not null check (char_length(recorded_by) between 1 and 128),
  created_at timestamptz not null default now(),
  constraint chk_project_runs_hardware_provenance check (
    (execution_class = 'PHYSICAL_QPU' or hardware = false)
    and (evidence_class = 'HARDWARE_VERIFIED' or hardware = false)
  )
);

create index if not exists idx_project_runs_project_created
  on project_runs (project_id, created_at desc);

create index if not exists idx_project_runs_org_created
  on project_runs (org_id, created_at desc);

create index if not exists idx_project_runs_pcid
  on project_runs (circuit_pcid);

create index if not exists idx_project_runs_lcid
  on project_runs (circuit_lcid);

create index if not exists idx_project_runs_qpy_sha256
  on project_runs (qpy_sha256)
  where qpy_sha256 is not null;

create index if not exists idx_project_runs_doi
  on project_runs (zenodo_doi)
  where zenodo_doi is not null;

create index if not exists idx_project_runs_campaign
  on project_runs (campaign_code)
  where campaign_code is not null;

create index if not exists idx_project_runs_receipt_sha256
  on project_runs (receipt_jcs_sha256);

-- -----------------------------------------------------------------------------
-- 3. Artifact Lineage & Relationships (`project_artifacts`)
-- -----------------------------------------------------------------------------

create table if not exists project_artifacts (
  artifact_id uuid primary key default gen_random_uuid(),
  project_id uuid not null references research_projects (project_id) on delete cascade,
  run_id uuid references project_runs (run_id) on delete cascade,
  org_id uuid not null,
  artifact_kind text not null check (
    artifact_kind in (
      'circuit_source',
      'compiled_qasm',
      'qpy_payload',
      'evidence_receipt_v2',
      'histogram_counts',
      'zenodo_bundle'
    )
  ),
  locator text not null check (char_length(locator) between 1 and 512),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  parent_artifact_id uuid references project_artifacts (artifact_id) on delete set null,
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now()
);

create index if not exists idx_project_artifacts_project
  on project_artifacts (project_id, created_at desc);

create index if not exists idx_project_artifacts_run
  on project_artifacts (run_id)
  where run_id is not null;

create index if not exists idx_project_artifacts_parent
  on project_artifacts (parent_artifact_id)
  where parent_artifact_id is not null;

create index if not exists idx_project_artifacts_sha256
  on project_artifacts (sha256);

-- -----------------------------------------------------------------------------
-- 4. Evidence-Linked Paper Drafts (`project_paper_drafts`)
-- -----------------------------------------------------------------------------

create table if not exists project_paper_drafts (
  draft_id uuid primary key default gen_random_uuid(),
  project_id uuid not null references research_projects (project_id) on delete cascade,
  org_id uuid not null,
  title text not null check (char_length(title) between 1 and 300),
  status text not null default 'DRAFT' check (
    status in (
      'DRAFT',
      'GAPS_FLAGGED',
      'GROUNDED_READY',
      'REJECTED_FIREWALL'
    )
  ),
  git_revision text check (git_revision is null or git_revision ~ '^[0-9a-f]{7,64}$'),
  sections jsonb not null default '[]'::jsonb check (jsonb_typeof(sections) = 'array'),
  evidence_links jsonb not null default '[]'::jsonb check (jsonb_typeof(evidence_links) = 'array'),
  evidence_gaps jsonb not null default '[]'::jsonb check (jsonb_typeof(evidence_gaps) = 'array'),
  firewall_violations jsonb not null default '[]'::jsonb check (jsonb_typeof(firewall_violations) = 'array'),
  review_manifest_jcs_sha256 text not null check (review_manifest_jcs_sha256 ~ '^[0-9a-f]{64}$'),
  created_by text not null check (char_length(created_by) between 1 and 128),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_project_paper_drafts_project_updated
  on project_paper_drafts (project_id, updated_at desc);

create index if not exists idx_project_paper_drafts_org_updated
  on project_paper_drafts (org_id, updated_at desc);

commit;
