-- Read-only guard for reviewed local + later approved target comparisons.
-- Run via a project administrator's dedicated metadata connection.
begin read only;
select
   to_regclass('public.workspace_provider_quotas') is not null as legacy_quotas,
   to_regclass('public.qpu_campaign_manifests') is not null as legacy_manifests,
   to_regprocedure('public.reserve_bluequbit_quota(uuid,numeric)') is not null as legacy_rpc,
   to_regnamespace('qal_bq') is not null as staged_schema_exists,
   to_regprocedure('public.qal_bluequbit(text,jsonb)') is not null as staged_rpc_exists,
   exists (select 1 from pg_roles where rolname='service_role' and rolbypassrls) as service_bypasses_rls;

select relname,relrowsecurity, has_table_privilege('service_role',c.oid,'select') as service_reads,
   has_table_privilege('service_role',c.oid,'update') as service_updates,
   has_table_privilege('authenticated',c.oid,'update') as authenticated_updates
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where (n.nspname='public' and c.relname in ('organizations','organization_members','workspaces',
  'projects','org_usage_ledger','workspace_provider_quotas','qpu_campaign_manifests'))
  or (n.nspname='qal_bq' and c.relkind='r')
order by n.nspname,c.relname;

select n.nspname,p.proname,p.prosecdef as elevated, pg_get_function_identity_arguments(p.oid) as args,
       has_function_privilege('anon',p.oid,'execute') as anon_exec,
       has_function_privilege('authenticated',p.oid,'execute') as member_exec,
       has_function_privilege('service_role',p.oid,'execute') as service_exec
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where (n.nspname='public' and p.proname in ('qal_bluequbit','reserve_bluequbit_quota','is_workspace_member'))
  or n.nspname='qal_bq'
order by n.nspname,p.proname;
rollback;
