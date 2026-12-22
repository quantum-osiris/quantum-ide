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
    and jsonb_typeof(project -> 'origin') = 'string'
    and char_length(project ->> 'origin') between 1 and 1024
    and jsonb_typeof(project -> 'source') = 'string'
    and octet_length(project ->> 'source') <= 300000
    and jsonb_typeof(project -> 'files') = 'object'
    and jsonb_typeof(project -> 'messages') = 'array'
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
  new.revision := old.revision + 1;
  new.updated_at := clock_timestamp();
  return new;
end;
$$;
revoke all on function public.horus_studio_revision() from public, anon, authenticated, service_role;
create trigger horus_studio_revision before update on public.horus_studio_projects
  for each row execute function public.horus_studio_revision();
commit;
