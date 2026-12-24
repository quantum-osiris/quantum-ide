-- Forward only. Leave historical credentials in place for scoped DELETE
-- (the vault's revoke path) and allow a one-way revoked_at update.
-- Do not modify evidence, archived campaigns, RLS, or provider allowlists.
create function public.qal_guard_retired_provider()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog
as $guard$
declare
  target text;
  compact text;
begin
  if tg_op = 'UPDATE' and old.provider = 'quantinuum_nexus' then
    if tg_table_name = 'tenant_provider_secrets' then
      if old.revoked_at is null and new.revoked_at is not null
         and (to_jsonb(new) - 'revoked_at' - 'updated_at') =
             (to_jsonb(old) - 'revoked_at' - 'updated_at') then
        return new;
      end if;
    end if;
    raise exception 'Retired provider records cannot be modified or reassigned' using errcode = '23514';
  end if;
  if new.provider = 'quantinuum_nexus' then
    raise exception 'Provider unavailable' using errcode = '23514';
  end if;

  if tg_table_name = 'tenant_provider_secrets' then
    -- Older unrelated credentials may carry obsolete config. Do not block
    -- label or token rotation purely because of untouched legacy metadata.
    if tg_op = 'UPDATE' and old.config = new.config and old.provider = new.provider then
      return new;
    end if;
    if new.config ? 'maxHqc' then
      raise exception 'Provider budget unavailable' using errcode = '23514';
    end if;
    if new.config ? 'defaultTarget' then
      -- Match the retired aliases in lib/quantum/research-backends.ts.
      target := lower(new.config ->> 'defaultTarget');
      compact := regexp_replace(target, '[[:space:]._:/-]+', '', 'g');
      if jsonb_typeof(new.config -> 'defaultTarget') is distinct from 'string'
         or compact ~ 'quantinuum|honeywell|helios'
         or compact ~ '^(qnexus|nexus|qccd|selene|(systemmodel|nexus)?h[12][0-9]*)$'
         or target ~ '(helios|h[12])[ ._:/-]*[0-9]+(sc|le|e|elite)($|[^a-z0-9])'
         or compact ~ 'h[12][0-9]*(sc|e|le|elite|emulator|simulator|syntaxchecker)$'
         or target ~ '(^|[[:space:]._:/-])(nexus|h[12])($|[[:space:]._:/-])' then
        raise exception 'Provider target unavailable' using errcode = '23514';
      end if;
    end if;
  end if;
  return new;
end
$guard$;

revoke all on function public.qal_guard_retired_provider() from public, anon, authenticated, service_role;

create trigger qal_retired_provider_vault
  before insert or update on public.tenant_provider_secrets
  for each row execute function public.qal_guard_retired_provider();

-- Legacy quotas were never installed on some deployments. See supabase/review.
do $quota$
begin
  if to_regclass('public.workspace_provider_quotas') is not null then
    create trigger qal_retired_provider_quota
      before insert or update on public.workspace_provider_quotas
      for each row execute function public.qal_guard_retired_provider();
  end if;
end
$quota$;
