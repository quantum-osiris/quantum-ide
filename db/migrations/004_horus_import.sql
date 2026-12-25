-- Run after 003 on a target with Managed Neon Auth enabled. The web login has
-- no direct access to the import, identity map, vault or auth tables.
begin;
set local lock_timeout='5s';
create schema qal_transition;
revoke all on schema qal_transition from public, qal_import, qal_app;

-- Keep the exact JSONB serialization from source PG17. The operator checks a
-- fresh source digest after transfer. No auth hashes or sessions are accepted.
create table qal_transition.snapshots (
  table_name text primary key check(table_name ~ '^[a-z][a-z0-9_]{0,62}$'),
  row_count integer not null check (row_count>=0),
  source_json text not null check (jsonb_typeof(source_json::jsonb)='array'
    and jsonb_array_length(source_json::jsonb)=row_count),
  source_sha256 text not null check (source_sha256=encode(sha256(convert_to(source_json,'UTF8')),'hex')),
  copied_at timestamptz not null default now()
);
create table qal_transition.subjects (
  original_id uuid primary key,
  neon_id uuid unique not null,
  email_digest text not null unique check (email_digest ~ '^[a-f0-9]{64}$'),
  source_verified_at timestamptz not null,
  revoked_at timestamptz
);
create table qal_transition.provider_vault (
  neon_id uuid not null references qal_transition.subjects(neon_id),
  org_id uuid not null, workspace_id uuid not null,
  provider text not null check(provider in ('ibm_quantum','bluequbit')),
  encrypted_access_token text not null check(encrypted_access_token ~ '^v1:[a-fA-F0-9]{24}:[a-fA-F0-9]{32}:([a-fA-F0-9]{2})+$'),
  revoked_at timestamptz, expires_at timestamptz,
  primary key (neon_id,org_id,workspace_id,provider)
);
revoke all on all tables in schema qal_transition from public, qal_import, qal_app;
-- The runtime can only resolve an imported ID. Verification of a signed,
-- non-impersonated session and email is mandatory before workspace access.
create function qal.horus_login_subject(address text) returns uuid
language sql stable security definer set search_path=pg_catalog as $$
  select u.id from neon_auth."user" u
  join qal_transition.subjects s on s.neon_id=u.id and s.revoked_at is null
  where lower(u.email)=lower(address) and not coalesce(u.banned,false)
    and s.email_digest=encode(sha256(convert_to(lower(u.email),'UTF8')),'hex')
    and (select count(*) from neon_auth."user" x where lower(btrim(x.email))=lower(address))=1
$$;
revoke all on function qal.horus_login_subject(text) from public, qal_import;
grant execute on function qal.horus_login_subject(text) to qal_app;

-- No unverified, reassigned, disabled or revoked imported account can use a
-- membership, including after a role change in a previously active session.
create function qal.horus_eligible() returns boolean
language sql stable security definer set search_path=pg_catalog as $$
  select exists (
    select 1 from neon_auth."user" u
    left join qal_transition.subjects s on s.neon_id=u.id
    where u.id=qal.actor() and u."emailVerified" is true and not coalesce(u.banned,false)
      and (s.neon_id is null or (s.revoked_at is null and
        s.email_digest=encode(sha256(convert_to(lower(u.email),'UTF8')),'hex')))
  )
$$;
revoke all on function qal.horus_eligible() from public, qal_import;
grant execute on function qal.horus_eligible() to qal_app;
create policy horus_eligible on qal.horus_memberships as restrictive for select to qal_app
  using (qal.horus_eligible());

create function qal.horus_backend_credentials(organization uuid, workspace uuid)
returns table(provider text,encrypted_access_token text)
language sql stable security definer set search_path=pg_catalog as $$
  select v.provider,v.encrypted_access_token
  from qal_transition.provider_vault v
  join qal.horus_memberships m on (m.user_id,m.org_id,m.workspace_id)=(v.neon_id,v.org_id,v.workspace_id)
  where v.neon_id=qal.actor() and v.org_id=organization and v.workspace_id=workspace
    and qal.horus_eligible() and qal.allowed(organization,true)
    and m.role in ('admin','owner') and v.revoked_at is null
    and (v.expires_at is null or v.expires_at>now())
$$;
revoke all on function qal.horus_backend_credentials(uuid,uuid) from public,qal_import;
grant execute on function qal.horus_backend_credentials(uuid,uuid) to qal_app;
commit;
