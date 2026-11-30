-- =============================================================================
-- OSIRIS Dual-Substrate Convergence Migration (Iteration 4)
-- Additive tenant-scoped tables for:
--   1. `public.substrate_nodes` (Node Alpha Android & Node Beta Desktop/WSL2)
--   2. `public.substrate_pairings` (Mutual cryptographic pairing records)
--   3. `public.execution_receipts_v2` (RFC 8785 EvidenceReceiptV2 + checkpoints)
-- Reuses `public.cli_job_queue` (from Sprint 5) via optional `target_node_id`
-- and `capsule_sha256` columns rather than introducing a parallel queue.
-- =============================================================================

begin;

-- 1. Substrate Nodes (Node Alpha Android & Node Beta Desktop/WSL2)
create table if not exists public.substrate_nodes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  workspace_id uuid references public.workspaces (id) on delete set null,
  node_id text not null check (char_length(node_id) between 4 and 128),
  substrate_role text not null check (substrate_role in ('NODE_ALPHA_ANDROID', 'NODE_BETA_DESKTOP')),
  display_name text not null check (char_length(display_name) between 2 and 160),
  registered_by uuid not null references auth.users (id) on delete cascade,
  key_id text not null check (char_length(key_id) between 4 and 128),
  public_key_pem text not null,
  signature_algorithm text not null check (signature_algorithm in ('Ed25519', 'ECDSA_P256')),
  key_backing text not null check (
    key_backing in (
      'ANDROID_KEYSTORE_STRONGBOX',
      'ANDROID_KEYSTORE_TEE',
      'SOFTWARE_EPHEMERAL',
      'DESKTOP_SOFTWARE_KEYRING'
    )
  ),
  capabilities jsonb not null default '{}'::jsonb,
  status text not null default 'ACTIVE' check (status in ('ACTIVE', 'OFFLINE', 'REVOKED')),
  last_heartbeat_at timestamptz not null default now(),
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  unique (org_id, node_id)
);

create index if not exists idx_substrate_nodes_org_status
  on public.substrate_nodes (org_id, status, last_heartbeat_at desc);

alter table public.substrate_nodes enable row level security;
revoke all on public.substrate_nodes from public, anon;
grant select, insert, update on public.substrate_nodes to authenticated;
grant all on public.substrate_nodes to service_role;

drop policy if exists substrate_nodes_select on public.substrate_nodes;
create policy substrate_nodes_select on public.substrate_nodes
  for select to authenticated
  using ((select public.is_org_member(org_id)));

drop policy if exists substrate_nodes_insert on public.substrate_nodes;
create policy substrate_nodes_insert on public.substrate_nodes
  for insert to authenticated
  with check (
    (select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member']))
    and (select auth.uid()) = registered_by
  );

drop policy if exists substrate_nodes_update on public.substrate_nodes;
create policy substrate_nodes_update on public.substrate_nodes
  for update to authenticated
  using ((select public.has_org_role(org_id, array['owner', 'admin', 'operator'])))
  with check ((select public.has_org_role(org_id, array['owner', 'admin', 'operator'])));

-- 2. Substrate Pairings (Node Alpha <-> Node Beta mutual challenge-response)
create table if not exists public.substrate_pairings (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  workspace_id uuid references public.workspaces (id) on delete set null,
  alpha_node_id text not null,
  beta_node_id text not null,
  pairing_challenge_sha256 text not null check (pairing_challenge_sha256 ~ '^[0-9a-f]{64}$'),
  alpha_signature_hex text not null,
  beta_signature_hex text not null,
  status text not null default 'PAIRED' check (status in ('PENDING', 'PAIRED', 'REVOKED', 'EXPIRED')),
  paired_by uuid not null references auth.users (id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (org_id, alpha_node_id, beta_node_id)
);

alter table public.substrate_pairings enable row level security;
revoke all on public.substrate_pairings from public, anon;
grant select, insert, update on public.substrate_pairings to authenticated;
grant all on public.substrate_pairings to service_role;

drop policy if exists substrate_pairings_select on public.substrate_pairings;
create policy substrate_pairings_select on public.substrate_pairings
  for select to authenticated
  using ((select public.is_org_member(org_id)));

drop policy if exists substrate_pairings_write on public.substrate_pairings;
create policy substrate_pairings_write on public.substrate_pairings
  for all to authenticated
  using ((select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member'])))
  with check (
    (select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member']))
    and (select auth.uid()) = paired_by
  );

-- 3. Extend existing `public.cli_job_queue` with optional node & capsule binding
alter table public.cli_job_queue
  add column if not exists target_node_id text,
  add column if not exists capsule_sha256 text check (capsule_sha256 is null or capsule_sha256 ~ '^[0-9a-f]{64}$');

-- 4. Execution Receipts v2 (RFC 8785 JCS + Ledger Checkpoints)
create table if not exists public.execution_receipts_v2 (
  receipt_id text primary key,
  org_id uuid not null references public.organizations (id) on delete cascade,
  workspace_id uuid references public.workspaces (id) on delete set null,
  node_id text not null,
  capsule_sha256 text not null check (capsule_sha256 ~ '^[0-9a-f]{64}$'),
  receipt_sha256 text not null unique check (receipt_sha256 ~ '^[0-9a-f]{64}$'),
  source_sha256 text not null check (source_sha256 ~ '^[0-9a-f]{64}$'),
  qasm_sha256 text not null check (qasm_sha256 ~ '^[0-9a-f]{64}$'),
  output_sha256 text not null check (output_sha256 ~ '^[0-9a-f]{64}$'),
  evidence_class text not null check (evidence_class in ('SIMULATED', 'MODELED', 'ESTIMATED', 'HARDWARE_VERIFIED')),
  signature_status text not null check (signature_status in ('UNSIGNED', 'SIGNED')),
  signer_key_id text,
  ledger_sequence integer not null check (ledger_sequence >= 0),
  entry_sha256 text not null check (entry_sha256 ~ '^[0-9a-f]{64}$'),
  previous_entry_sha256 text not null check (previous_entry_sha256 ~ '^[0-9a-f]{64}$'),
  receipt_json jsonb not null,
  created_by uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create index if not exists idx_execution_receipts_v2_org
  on public.execution_receipts_v2 (org_id, ledger_sequence desc);

alter table public.execution_receipts_v2 enable row level security;
revoke all on public.execution_receipts_v2 from public, anon;
grant select, insert on public.execution_receipts_v2 to authenticated;
grant all on public.execution_receipts_v2 to service_role;
revoke update, delete on public.execution_receipts_v2 from authenticated;

drop policy if exists execution_receipts_v2_select on public.execution_receipts_v2;
create policy execution_receipts_v2_select on public.execution_receipts_v2
  for select to authenticated
  using ((select public.is_org_member(org_id)));

drop policy if exists execution_receipts_v2_insert on public.execution_receipts_v2;
create policy execution_receipts_v2_insert on public.execution_receipts_v2
  for insert to authenticated
  with check (
    (select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member']))
    and (select auth.uid()) = created_by
  );

commit;
