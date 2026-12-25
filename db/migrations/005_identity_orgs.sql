-- PostgreSQL 15+ on Neon. Apply once after 004 as the migrator.
-- Phase 1 of the Supabase retirement: organizations, members, workspaces and
-- the organization audit log move to qal. Row-level security replaces the
-- Supabase policies; the runtime role qal_app never bypasses it.
-- User IDs are Neon Auth IDs. Imported Supabase IDs are mapped through
-- qal_transition.subjects at copy time, never at request time.
begin;
set local lock_timeout = '5s';

-- The caller's role in an organization, from the transaction-local principal.
create function qal.role_in(tenant uuid) returns text
language sql stable set search_path=pg_catalog as $$
  select case when qal.actor() is null then null
    else nullif(current_setting('qal.memberships',true),'')::jsonb ->> tenant::text end
$$;
create function qal.administers(tenant uuid) returns boolean
language sql stable set search_path=pg_catalog as $$
  select coalesce(qal.role_in(tenant) in ('owner','admin'), false)
$$;

create table qal.organizations (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$'),
  name text not null check (char_length(name) between 1 and 120),
  plan_tier text not null default 'research' check (plan_tier in ('research','pro','enterprise')),
  monthly_shot_quota integer not null default 50000 check (monthly_shot_quota >= 0),
  monthly_token_quota integer not null default 500000 check (monthly_token_quota >= 0),
  stripe_customer_id text unique,
  stripe_subscription_id text unique,
  billing_status text not null default 'active',
  sso_enforced boolean not null default false,
  sso_provider_domain text check (sso_provider_domain is null or sso_provider_domain ~ '^[a-z0-9.-]{3,253}$'),
  sso_idp_metadata_url text check (sso_idp_metadata_url is null or sso_idp_metadata_url ~ '^https://'),
  retention_days integer not null default 365 check (retention_days between 1 and 3650),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table qal.organization_members (
  org_id uuid not null references qal.organizations(id) on delete cascade,
  user_id uuid not null,
  role text not null default 'member' check (role in ('owner','admin','operator','member','viewer')),
  joined_at timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index organization_members_user on qal.organization_members (user_id, org_id);

create table qal.workspaces (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references qal.organizations(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  default_backend text not null default 'aer_simulator',
  sandbox_quota_mb integer not null default 512 check (sandbox_quota_mb between 64 and 8192),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index workspaces_org on qal.workspaces (org_id, created_at);

create table qal.org_audit_logs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references qal.organizations(id) on delete cascade,
  actor_id uuid,
  event_type text not null check (char_length(event_type) between 2 and 120),
  resource_type text not null check (char_length(resource_type) between 2 and 80),
  resource_id text,
  governance_tier smallint check (governance_tier is null or governance_tier in (1,2,3)),
  summary text not null default '' check (char_length(summary) <= 2000),
  metadata jsonb not null default '{}'::jsonb check (octet_length(metadata::text) <= 65536),
  created_at timestamptz not null default now()
);
create index org_audit_logs_org_created on qal.org_audit_logs (org_id, created_at desc);
create trigger immutable before update or delete or truncate on qal.org_audit_logs
  for each statement execute function qal.immutable();

do $$
declare t regclass;
begin
  foreach t in array array['qal.organizations','qal.organization_members','qal.workspaces',
      'qal.org_audit_logs']::regclass[] loop
    execute format('alter table %s enable row level security', t);
    execute format('alter table %s force row level security', t);
    execute format('revoke all on %s from public, qal_app, qal_import', t);
  end loop;
end $$;

-- Organizations: members read; owners and admins edit settings. Quotas,
-- billing and identity columns are never writable by the application role.
grant select on qal.organizations to qal_app;
grant update (name, sso_enforced, sso_provider_domain, sso_idp_metadata_url, retention_days, updated_at)
  on qal.organizations to qal_app;
create policy member_read on qal.organizations for select to qal_app using (qal.allowed(id, false));
create policy admin_update on qal.organizations for update to qal_app
  using (qal.administers(id)) with check (qal.administers(id));

-- Members: a user always sees their own rows (needed to build the principal);
-- other rows only inside an organization they belong to. Only owners and
-- admins change membership, and only an owner can grant or remove an owner.
grant select, insert, delete on qal.organization_members to qal_app;
grant update (role) on qal.organization_members to qal_app;
create policy self_read on qal.organization_members for select to qal_app
  using (user_id = qal.actor() or qal.allowed(org_id, false));
create policy admin_insert on qal.organization_members for insert to qal_app
  with check (qal.administers(org_id) and (role <> 'owner' or qal.role_in(org_id) = 'owner'));
create policy admin_update on qal.organization_members for update to qal_app
  using (qal.administers(org_id) and (role <> 'owner' or qal.role_in(org_id) = 'owner'))
  with check (qal.administers(org_id) and (role <> 'owner' or qal.role_in(org_id) = 'owner'));
create policy admin_delete on qal.organization_members for delete to qal_app
  using (qal.administers(org_id) and (role <> 'owner' or qal.role_in(org_id) = 'owner'));

-- An unverified, banned or revoked account sees no membership at all.
create policy eligible on qal.organization_members as restrictive for select to qal_app
  using (qal.horus_eligible());

-- An organization never loses its last owner.
create function qal.keep_an_owner() returns trigger language plpgsql
security definer set search_path=pg_catalog as $$
begin
  -- An organization being deleted takes its members with it.
  if old.role = 'owner' and exists (select 1 from qal.organizations o where o.id = old.org_id)
      and (tg_op = 'DELETE' or new.role <> 'owner') and not exists (
      select 1 from qal.organization_members m
      where m.org_id = old.org_id and m.role = 'owner' and m.user_id <> old.user_id) then
    raise exception 'organization needs an owner' using errcode = '23514';
  end if;
  return coalesce(new, old);
end $$;
create trigger keep_an_owner before update or delete on qal.organization_members
  for each row execute function qal.keep_an_owner();

-- Workspaces: members read; owners and admins create and rename.
grant select, insert on qal.workspaces to qal_app;
grant update (name, default_backend, sandbox_quota_mb, updated_at) on qal.workspaces to qal_app;
create policy member_read on qal.workspaces for select to qal_app using (qal.allowed(org_id, false));
create policy admin_insert on qal.workspaces for insert to qal_app
  with check (qal.administers(org_id) and created_by = qal.actor());
create policy admin_update on qal.workspaces for update to qal_app
  using (qal.administers(org_id)) with check (qal.administers(org_id));

-- Audit log: append-only. Members read; writers append as themselves.
grant select, insert on qal.org_audit_logs to qal_app;
create policy member_read on qal.org_audit_logs for select to qal_app using (qal.allowed(org_id, false));
create policy self_append on qal.org_audit_logs for insert to qal_app
  with check (qal.allowed(org_id, true) and actor_id = qal.actor());

-- First organization for a signed-in account with none: the organization,
-- the owner membership, a default workspace and an audit entry, atomically.
create function qal.create_organization(org_slug text, org_name text, workspace_name text)
returns table (org_id uuid, workspace_id uuid)
language plpgsql security definer set search_path=pg_catalog as $$
declare
  me uuid := qal.actor();
  org uuid;
  ws uuid;
begin
  if me is null or not qal.horus_eligible() then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if exists (select 1 from qal.organization_members m where m.user_id = me) then
    raise exception 'already a member of an organization' using errcode = '23505';
  end if;
  insert into qal.organizations (slug, name, created_by) values (org_slug, org_name, me) returning id into org;
  insert into qal.organization_members (org_id, user_id, role) values (org, me, 'owner');
  insert into qal.workspaces (org_id, name, created_by) values (org, workspace_name, me) returning id into ws;
  insert into qal.org_audit_logs (org_id, actor_id, event_type, resource_type, resource_id, summary)
    values (org, me, 'organization.created', 'organization', org::text, 'Organization created');
  return query select org, ws;
end $$;
revoke all on function qal.create_organization(text, text, text) from public, qal_import;
grant execute on function qal.create_organization(text, text, text) to qal_app;

-- The sign-in page asks whether an email domain must use SSO before any
-- session exists. It learns only the SSO policy, never the organization.
create function qal.sso_policy_for_domain(domain text)
returns table (sso_enforced boolean, sso_provider_domain text, sso_idp_metadata_url text)
language sql stable security definer set search_path=pg_catalog as $$
  select o.sso_enforced, o.sso_provider_domain, o.sso_idp_metadata_url
  from qal.organizations o
  where o.sso_enforced and o.sso_provider_domain = lower(btrim(domain))
  order by o.created_at limit 1
$$;
revoke all on function qal.sso_policy_for_domain(text) from public, qal_import;
grant execute on function qal.sso_policy_for_domain(text) to qal_app;

revoke all on function qal.role_in(uuid), qal.administers(uuid), qal.keep_an_owner() from public;
grant execute on function qal.role_in(uuid), qal.administers(uuid) to qal_app;

-- The phase 4 copy uses qal_import with a per-organization scope, as for projects.
grant select, insert on qal.organizations, qal.organization_members, qal.workspaces, qal.org_audit_logs to qal_import;
create policy import_read on qal.organizations for select to qal_import
  using (id = nullif(current_setting('qal.import_org', true), '')::uuid);
create policy import_insert on qal.organizations for insert to qal_import
  with check (id = nullif(current_setting('qal.import_org', true), '')::uuid);
do $$
declare t regclass;
begin
  foreach t in array array['qal.organization_members','qal.workspaces','qal.org_audit_logs']::regclass[] loop
    execute format('create policy import_read on %s for select to qal_import
      using (org_id = nullif(current_setting(''qal.import_org'', true), '''')::uuid)', t);
    execute format('create policy import_insert on %s for insert to qal_import
      with check (org_id = nullif(current_setting(''qal.import_org'', true), '''')::uuid)', t);
  end loop;
end $$;
commit;
