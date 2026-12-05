-- RC1 BLKR-01 database-level checks. Runs inside one transaction and rolls back.
-- Each check raises on failure; reaching the end means every check passed.
\set ON_ERROR_STOP 1
begin;

-- 1. anon may execute no public function.
do $$ declare n int; begin
  select count(*) into n from pg_proc p join pg_namespace s on s.oid=p.pronamespace
   where s.nspname='public' and has_function_privilege('anon', p.oid, 'EXECUTE');
  if n <> 0 then raise exception 'anon can execute % public functions', n; end if;
end $$;

-- 2. every SECURITY DEFINER function pins search_path.
do $$ declare n int; begin
  select count(*) into n from pg_proc p join pg_namespace s on s.oid=p.pronamespace
   where s.nspname='public' and p.prosecdef
     and not coalesce(array_to_string(p.proconfig, ','), '') like '%search_path%';
  if n <> 0 then raise exception '% SECURITY DEFINER functions without pinned search_path', n; end if;
end $$;

-- 3. RLS on every public table.
do $$ declare n int; begin
  select count(*) into n from pg_class c join pg_namespace s on s.oid=c.relnamespace
   where s.nspname='public' and c.relkind='r' and not c.relrowsecurity;
  if n <> 0 then raise exception '% public tables without RLS', n; end if;
end $$;

-- 4. Two tenants; user A must not see or spend tenant B.
insert into auth.users(id,email) values
  ('00000000-0000-0000-0000-00000000000a','a@test.invalid'),
  ('00000000-0000-0000-0000-00000000000b','b@test.invalid');
insert into public.organizations(id, name, slug, created_by) values
  ('10000000-0000-0000-0000-00000000000a','Org A','org-a','00000000-0000-0000-0000-00000000000a'),
  ('10000000-0000-0000-0000-00000000000b','Org B','org-b','00000000-0000-0000-0000-00000000000b');
-- trg_org_auto_owner adds each creator as owner.

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}', true);
do $$ declare n int; begin
  select count(*) into n from public.organizations where id='10000000-0000-0000-0000-00000000000b';
  if n <> 0 then raise exception 'cross-tenant read: user A sees org B'; end if;
  begin
    perform public.consume_org_quota('10000000-0000-0000-0000-00000000000b', 1, 0, 0);
    raise exception 'cross-tenant quota spend allowed';
  exception when others then
    if sqlerrm not like '%access denied%' then raise; end if;
  end;
  begin
    perform public.consume_org_quota('10000000-0000-0000-0000-00000000000a', -1, 0, 0);
    raise exception 'negative quota delta allowed';
  exception when others then
    if sqlerrm not like '%non-negative%' then raise; end if;
  end;
end $$;

-- 5. anon sees no tenant rows.
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ declare n int; begin
  begin
    select count(*) into n from public.organizations;
    if n <> 0 then raise exception 'anon reads % organizations', n; end if;
  exception when insufficient_privilege then null;
  end;
end $$;

reset role;
\echo 'RC1 postgres acceptance: all checks passed (transaction rolled back)'
rollback;
