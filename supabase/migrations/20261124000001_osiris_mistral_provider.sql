-- =============================================================================
-- OSIRIS Quantum IDE — Mistral AI (Codestral) BYOK provider
-- Extends tenant_provider_secrets.provider CHECK constraint to allow `mistral`
-- so organizations can store an encrypted Mistral key in the vault and the
-- Copilot model resolver can route to codestral-latest via tenant BYOK.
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
      'openai',
      'anthropic',
      'mistral'
    )
  );
