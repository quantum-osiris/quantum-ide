-- LOCAL RESET ONLY. Replace this script for the unapplied 20261213000001
-- step in an isolated, freshly constructed shadow database with no user content.
-- The original tracked file and production history remain unchanged.
begin;
do $guard$
begin
  if current_setting('qal.test_scope',true) is distinct from 'disposable'
     or to_regclass('public.workspace_provider_quotas') is not null
     or to_regclass('public.qpu_campaign_manifests') is not null
     or to_regprocedure('public.reserve_bluequbit_quota(uuid,numeric)') is not null then
    raise exception 'Requires disposable database with no legacy BlueQubit quota objects';
  end if;
end
$guard$;
create table public.workspace_provider_quotas (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  provider text not null default 'bluequbit'
    check (provider in ('bluequbit', 'ibm_quantum', 'ionq', 'aws_braket', 'quantinuum_nexus')),
  monthly_cap_usd numeric(12, 4) not null default 0 check (monthly_cap_usd >= 0),
  reserved_usd numeric(12, 4) not null default 0 check (reserved_usd >= 0),
  spent_usd numeric(12, 4) not null default 0 check (spent_usd >= 0),
  reset_at timestamptz not null default date_trunc('month', now() at time zone 'utc'),
  updated_at timestamptz not null default now(),
  constraint workspace_provider_quotas_budget_check
    check (reserved_usd + spent_usd <= monthly_cap_usd)
);

alter table public.workspace_provider_quotas enable row level security;

revoke all on public.workspace_provider_quotas from public, anon, authenticated;
grant select, insert, update on public.workspace_provider_quotas to service_role;

-- Preregistered PHYSICAL_QPU campaign manifest lock (G7): once locked, a
-- campaign's backends/qubits/shots/trials and compute budget ceilings are
-- immutable for the campaign's lifetime.
create table public.qpu_campaign_manifests (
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

revoke all on public.qpu_campaign_manifests from public, anon, authenticated;
grant select, insert, update on public.qpu_campaign_manifests to service_role;

-- Fail-closed quota reservation: raises when the reservation would exceed the
-- monthly cap. Returns the remaining budget after reservation.
create function public.reserve_bluequbit_quota(
  p_workspace_id uuid,
  p_amount_usd numeric
) returns numeric
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_cap numeric;
  v_reserved numeric;
  v_spent numeric;
begin
  if current_user <> 'service_role' or p_amount_usd is null or p_amount_usd < 0
     or p_amount_usd <> round(p_amount_usd, 4) or p_amount_usd::text in ('NaN','Infinity','-Infinity') then
    raise exception 'Invalid reservation';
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

revoke execute on function public.reserve_bluequbit_quota(uuid, numeric) from public, anon, authenticated;
grant execute on function public.reserve_bluequbit_quota(uuid, numeric) to service_role;

commit;
