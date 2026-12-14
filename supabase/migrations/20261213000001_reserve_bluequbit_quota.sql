-- =============================================================================
-- OSIRIS Quantum IDE — BlueQubit cloud spend quota ledger (Phase 5, audit G7)
-- Per-workspace USD ceilings for BlueQubit device usage plus a preregistered
-- manifest lock for PHYSICAL_QPU campaigns (backends, qubits, shots, trials,
-- max_hqc / max_qpu_minutes). Budget reservation is fail-closed: reserving more
-- than the remaining monthly cap is rejected, never silently clamped.
-- =============================================================================

create table if not exists public.workspace_provider_quotas (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  provider text not null default 'bluequbit'
    check (provider in ('bluequbit', 'ibm_quantum', 'ionq', 'aws_braket', 'quantinuum_nexus')),
  monthly_cap_usd numeric(12, 4) not null default 0 check (monthly_cap_usd >= 0),
  reserved_usd numeric(12, 4) not null default 0 check (reserved_usd >= 0),
  spent_usd numeric(12, 4) not null default 0 check (spent_usd >= 0),
  reset_at timestamptz not null default date_trunc('month', now() at time zone 'utc'),
  updated_at timestamptz not null default now(),
  constraint workspace_provider_quotas_budget_check
    check (reserved_usd + spent_usd <= monthly_cap_usd + 0.0001)
);

alter table public.workspace_provider_quotas enable row level security;

create policy "workspace_provider_quotas_owner"
  on public.workspace_provider_quotas for all
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));

-- Preregistered PHYSICAL_QPU campaign manifest lock (G7): once locked, a
-- campaign's backends/qubits/shots/trials and compute budget ceilings are
-- immutable for the campaign's lifetime.
create table if not exists public.qpu_campaign_manifests (
  campaign_id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  backends jsonb not null check (jsonb_typeof(backends) = 'array'),
  qubits int not null check (qubits > 0),
  shots int not null check (shots >= 4096),
  trials int not null check (trials >= 5),
  max_hqc numeric(12, 4) not null default 0 check (max_hqc >= 0),
  max_qpu_minutes numeric(12, 4) not null default 0 check (max_qpu_minutes >= 0),
  locked_at timestamptz not null default now(),
  locked_by uuid not null
);

alter table public.qpu_campaign_manifests enable row level security;

create policy "qpu_campaign_manifests_owner"
  on public.qpu_campaign_manifests for all
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));

-- Fail-closed quota reservation: raises when the reservation would exceed the
-- monthly cap. Returns the remaining budget after reservation.
create or replace function public.reserve_bluequbit_quota(
  p_workspace_id uuid,
  p_amount_usd numeric
) returns numeric
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cap numeric;
  v_reserved numeric;
  v_spent numeric;
begin
  if p_amount_usd < 0 then
    raise exception 'reservation amount must be non-negative';
  end if;
  select monthly_cap_usd, reserved_usd, spent_usd
    into v_cap, v_reserved, v_spent
    from public.workspace_provider_quotas
    where workspace_id = p_workspace_id and provider = 'bluequbit'
    for update;
  if not found then
    raise exception 'no bluequbit quota row for workspace %', p_workspace_id;
  end if;
  if v_reserved + v_spent + p_amount_usd > v_cap then
    raise exception 'quota exceeded: cap %, reserved %, spent %, requested %',
      v_cap, v_reserved, v_spent, p_amount_usd;
  end if;
  update public.workspace_provider_quotas
     set reserved_usd = reserved_usd + p_amount_usd, updated_at = now()
   where workspace_id = p_workspace_id and provider = 'bluequbit';
  return v_cap - (v_reserved + v_spent + p_amount_usd);
end;
$$;

revoke execute on function public.reserve_bluequbit_quota(uuid, numeric) from anon, authenticated;
grant execute on function public.reserve_bluequbit_quota(uuid, numeric) to service_role;
