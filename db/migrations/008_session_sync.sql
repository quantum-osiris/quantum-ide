-- After 007. Preserve private project metadata and workspace history.
-- The importer runs as the migration owner. Only the server can assume qal_app.
begin;
set local lock_timeout = '5s';

create table qal.osiris_projects (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 200),
  description text not null default '' check (char_length(description) <= 4000),
  archived boolean not null default false,
  owner_id uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table qal.osiris_projects enable row level security;
alter table qal.osiris_projects force row level security;
revoke all on qal.osiris_projects from public, qal_worker, qal_import, qal_app;
grant select on qal.osiris_projects to qal_app;
create policy personal on qal.osiris_projects for select to qal_app
  using (owner_id=qal.actor() and qal.horus_eligible());

create table qal.workspace_sync_blobs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references qal.organizations(id),
  workspace_id uuid not null references qal.workspaces(id),
  file_path text not null check (char_length(file_path) between 1 and 240),
  content_sha256 text not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  storage_object_path text not null,
  git_branch text not null default 'main',
  commit_sha text,
  updated_by uuid not null,
  updated_at timestamptz not null default now(),
  unique (org_id, workspace_id, file_path)
);
create table qal.copilot_sessions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references qal.organizations(id),
  workspace_id uuid references qal.workspaces(id),
  project_id uuid,
  title text not null check (char_length(title) between 1 and 200),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (org_id, project_id) references qal.projects(org_id,id),
  unique(org_id, id)
);
create index copilot_sessions_org on qal.copilot_sessions(org_id, updated_at desc);
create table qal.copilot_messages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  session_id uuid not null,
  role text not null check (role in ('user','assistant','tool')),
  content text not null default '',
  tool_calls jsonb not null default '[]',
  created_by uuid,
  created_at timestamptz not null default now(),
  foreign key (org_id, session_id) references qal.copilot_sessions(org_id,id)
);
create index copilot_messages_session on qal.copilot_messages(session_id, created_at);

do $$
declare t regclass;
begin
  foreach t in array array['qal.workspace_sync_blobs','qal.copilot_sessions','qal.copilot_messages']::regclass[] loop
    execute format('alter table %s enable row level security', t);
    execute format('alter table %s force row level security', t);
    execute format('revoke all on %s from public, qal_app, qal_import, qal_worker', t);
    execute format('grant select on %s to qal_app', t);
    execute format('create policy scope on %s as restrictive for all to qal_app using (
      qal.horus_eligible() and qal.allowed(org_id,false) and org_id in
      (select m.org_id from qal.organization_members m join qal.organizations o on m.org_id=o.id
       where m.user_id=qal.actor() and not o.sso_enforced and m.role=qal.role_in(o.id))
    )', t);
  end loop;
end $$;
create policy view_files on qal.workspace_sync_blobs for select to qal_app using (
  exists(select 1 from qal.horus_memberships m where m.user_id=qal.actor()
    and (m.org_id,m.workspace_id)=(workspace_sync_blobs.org_id,workspace_sync_blobs.workspace_id)));
create policy view_sessions on qal.copilot_sessions for select to qal_app using (
  created_by=qal.actor() and (workspace_id is null or exists (
    select 1 from qal.horus_memberships m where m.user_id=qal.actor()
      and (m.org_id,m.workspace_id)=(copilot_sessions.org_id,copilot_sessions.workspace_id))));
create policy view_messages on qal.copilot_messages for select to qal_app using (
  exists(select 1 from qal.copilot_sessions s where s.id=session_id and s.org_id=copilot_messages.org_id));
commit;
