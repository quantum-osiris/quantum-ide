-- The project contains private source, editor files and conversation history.
-- Use the same Supabase Auth identities and publishable key as the existing workspace.
begin;
create table public.horus_studio_projects (
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id uuid not null,
  project jsonb not null,
  title text generated always as (project ->> 'title') stored not null,
  revision integer not null default 1 check (revision > 0),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (owner_id, id),
  constraint studio_snapshot check ((
    jsonb_typeof(project) = 'object'
    and project ->> 'schema' = 'horus.studio/1'
    and project ->> 'id' = id::text
    and jsonb_typeof(project -> 'title') = 'string'
    and char_length(project ->> 'title') between 1 and 240
    and (project ->> 'title') ~ '[^[:space:]]'
    and jsonb_typeof(project -> 'origin') = 'string'
    and char_length(project ->> 'origin') between 1 and 1024
    and (project ->> 'origin') ~ '[^[:space:]]'
    and jsonb_typeof(project -> 'source') = 'string'
    and octet_length(project ->> 'source') between 1 and 300000
    and (project ->> 'source') ~ '[^[:space:]]'
    and jsonb_typeof(project -> 'files') = 'object'
    and jsonb_typeof(project -> 'messages') = 'array'
    and (not (project ? 'active') or (
      jsonb_typeof(project -> 'active') = 'string'
      and ((project ->> 'active') = 'source.txt' or (project -> 'files') ? (project ->> 'active'))
    ))
    and (not (project ? 'reference') or (
      jsonb_typeof(project -> 'reference') = 'object'
      and jsonb_typeof(project #> '{reference,original}') = 'string'
      and (project #>> '{reference,original}') ~ '^[a-f0-9]{64}$'
      and jsonb_typeof(project #> '{reference,forSource}') = 'string'
      and (project #>> '{reference,forSource}') ~ '^[a-f0-9]{64}$'
      and jsonb_typeof(project #> '{reference,distribution}') in ('object', 'array')
    ))
    -- PostgreSQL includes extra spaces in reserialized JSON. Cap that representation too.
    and octet_length(project::text) <= 4194304
  ) is true)
);
create index horus_studio_recent on public.horus_studio_projects (owner_id, updated_at desc, id);
alter table public.horus_studio_projects enable row level security;
alter table public.horus_studio_projects force row level security;
revoke all on public.horus_studio_projects from public, anon, authenticated, service_role;
grant select, delete on public.horus_studio_projects to authenticated;
grant insert (id, project), update (project) on public.horus_studio_projects to authenticated;

create policy horus_studio_owner on public.horus_studio_projects for all to authenticated
using (
  owner_id = (select auth.uid())
  and coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'false'
)
with check (
  owner_id = (select auth.uid())
  and coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'false'
);

create function public.horus_studio_revision() returns trigger
language plpgsql set search_path = '' as $$
begin
  -- Authenticated owners also have column-level writes through PostgREST.
  -- Validate the collections here even if the Next.js route was not involved.
  if jsonb_typeof(new.project -> 'files') is distinct from 'object'
     or jsonb_typeof(new.project -> 'messages') is distinct from 'array' then
    raise exception 'Invalid Studio collections' using errcode = '23514';
  end if;
  if (select count(*) from jsonb_object_keys(new.project -> 'files')) > 128
     or exists (
       select 1 from jsonb_each(new.project -> 'files') as f
       where f.key !~ '^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,119}[.](py|dna|md|txt|json|qasm)$'
         or f.key like '%..%' or lower(f.key) = 'source.txt'
         or jsonb_typeof(f.value) <> 'string'
     ) or exists (
       select 1 from jsonb_array_elements(new.project -> 'messages') as m
       where jsonb_typeof(m.value) <> 'object'
         or (m.value ->> 'role' in ('user', 'assistant')) is not true
         or jsonb_typeof(m.value -> 'text') is distinct from 'string'
     ) then
    raise exception 'Invalid Studio file or message' using errcode = '23514';
  end if;
  if tg_op = 'UPDATE' then
    new.revision := old.revision + 1;
    new.updated_at := clock_timestamp();
  end if;
  return new;
end;
$$;
revoke all on function public.horus_studio_revision() from public, anon, authenticated, service_role;
create trigger horus_studio_revision before insert or update on public.horus_studio_projects
  for each row execute function public.horus_studio_revision();
commit;
