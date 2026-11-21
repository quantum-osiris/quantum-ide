-- =============================================================================
-- OSIRIS Quantum IDE — Quantinuum Nexus Integration (QNT-01 .. QNT-03)
-- Extends tenant_provider_secrets with `quantinuum_nexus` + non-secret config,
-- and adds DB-enforced hardware attestation columns on `verified_dispositions`.
-- =============================================================================

-- 1. Extend tenant_provider_secrets provider CHECK constraint to include quantinuum_nexus
do $$
declare
  v_constraint text;
begin
  for v_constraint in
    select con.conname
    from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    join pg_namespace nsp on nsp.oid = rel.relnamespace
    where nsp.nspname = 'public'
      and rel.relname = 'tenant_provider_secrets'
      and con.contype = 'c'
      and pg_get_constraintdef(con.oid) like '%provider%'
  loop
    execute format('alter table public.tenant_provider_secrets drop constraint %I', v_constraint);
  end loop;
end
$$;

alter table public.tenant_provider_secrets
  add constraint tenant_provider_secrets_provider_check
  check (
    provider in (
      'github',
      'zenodo',
      'ibm_quantum',
      'ionq',
      'aws_braket',
      'quantinuum_nexus',
      'openai',
      'anthropic'
    )
  );

alter table public.tenant_provider_secrets
  add column if not exists config jsonb not null default '{}'::jsonb;

-- 2. Hardware attestation columns & invariant check on verified_dispositions
-- Guarantees simulated/syntax-checker runs can NEVER set hardware=true or HARDWARE_ATTESTED.
alter table public.verified_dispositions
  add column if not exists hardware boolean not null default false,
  add column if not exists evidence_class text not null default 'SIMULATED',
  add column if not exists provider_name text,
  add column if not exists provider_job_id text,
  add column if not exists shots_executed integer,
  add column if not exists hqc_cost numeric(12, 4),
  add column if not exists calibration_metadata jsonb not null default '{}'::jsonb;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'verified_dispositions_hardware_attestation_check'
  ) then
    alter table public.verified_dispositions
      add constraint verified_dispositions_hardware_attestation_check
      check (
        (hardware = false and evidence_class = 'SIMULATED')
        or (hardware = true and evidence_class = 'HARDWARE_ATTESTED' and provider_job_id is not null)
      );
  end if;
end
$$;
