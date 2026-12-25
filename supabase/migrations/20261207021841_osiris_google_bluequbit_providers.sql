-- =============================================================================
-- OSIRIS Quantum IDE — Google Gemini & BlueQubit BYOK providers
-- Extends tenant_provider_secrets.provider CHECK constraint to allow `google`
-- and `bluequbit` while preserving all existing provider identifiers.
-- =============================================================================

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
      'bluequbit',
      'openai',
      'anthropic',
      'mistral',
      'google'
    )
  );
