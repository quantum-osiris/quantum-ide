-- SAGE Family Connect — authenticated family, pairing, devices, and
-- end-to-end-encrypted messaging storage.
--
-- Apply with the Supabase CLI (`supabase db push`) after the existing
-- Sage Finds storage migration. Requires Supabase Auth (email/password).
--
-- Security model:
--   * Supabase Auth supplies the individual identity. Every RPC derives the
--     caller from auth.uid(); the client never passes a user id.
--   * Tables have RLS enabled with NO direct policies and all table privileges
--     are revoked from anon/authenticated. Access goes only through the
--     SECURITY DEFINER RPCs below, which validate membership, device keys,
--     invite state, and envelope addressing server-side.
--   * Invite tokens are never stored: only SHA-256(token) is kept, and only
--     family owners can mint or revoke invites. Invites are single-use,
--     expire, and are consumed inside a row lock.
--   * Private keys never reach the server. `family_devices.public_jwk` holds
--     only P-256 public keys; `family_envelopes` holds only per-recipient
--     ciphertext addressed to a registered, non-revoked device.

-- ── Internal schema (not exposed through PostgREST) ─────────────────────────

create schema if not exists family_private;
revoke all on schema family_private from public, anon, authenticated;

-- ── Tables ──────────────────────────────────────────────────────────────────

create table if not exists public.family_profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 60),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.family_families (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 60),
  created_by uuid not null references auth.users (id) on delete restrict,
  created_at timestamptz not null default now()
);

create table if not exists public.family_members (
  user_id uuid primary key references auth.users (id) on delete cascade,
  family_id uuid not null references public.family_families (id) on delete cascade,
  role text not null check (role in ('owner', 'member')),
  joined_at timestamptz not null default now()
);
create index if not exists family_members_family_idx
  on public.family_members (family_id);

create table if not exists public.family_invites (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.family_families (id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  used_by uuid references auth.users (id) on delete set null,
  revoked_at timestamptz
);
create index if not exists family_invites_family_idx
  on public.family_invites (family_id, created_at desc);

create table if not exists public.family_devices (
  device_id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  key_id text not null check (key_id ~ '^[0-9a-f]{64}$'),
  public_jwk jsonb not null check (jsonb_typeof(public_jwk) = 'object'),
  label text not null check (char_length(label) between 1 and 60),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz,
  revoked_at timestamptz
);
create index if not exists family_devices_user_idx
  on public.family_devices (user_id);

create table if not exists public.family_messages (
  id uuid primary key,
  family_id uuid not null references public.family_families (id) on delete cascade,
  sender_id uuid not null references auth.users (id) on delete cascade,
  sender_device_id uuid not null references public.family_devices (device_id) on delete restrict,
  reply_to_id uuid references public.family_messages (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists family_messages_family_created_idx
  on public.family_messages (family_id, created_at, id);

create table if not exists public.family_envelopes (
  message_id uuid not null references public.family_messages (id) on delete cascade,
  recipient_user_id uuid not null references auth.users (id) on delete cascade,
  recipient_device_id uuid not null references public.family_devices (device_id) on delete cascade,
  recipient_key_id text not null check (recipient_key_id ~ '^[0-9a-f]{64}$'),
  version smallint not null default 1 check (version = 1),
  ephemeral_public_key jsonb not null check (jsonb_typeof(ephemeral_public_key) = 'object'),
  salt text not null check (salt ~ '^[A-Za-z0-9_-]{43}$'),
  iv text not null check (iv ~ '^[A-Za-z0-9_-]{16}$'),
  ciphertext text not null check (ciphertext ~ '^[A-Za-z0-9_-]+$' and char_length(ciphertext) between 16 and 48000),
  created_at timestamptz not null default now(),
  primary key (message_id, recipient_device_id)
);
create index if not exists family_envelopes_recipient_idx
  on public.family_envelopes (recipient_user_id, message_id);

create table if not exists public.family_receipts (
  message_id uuid not null references public.family_messages (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  delivered_at timestamptz,
  read_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (message_id, user_id)
);
create index if not exists family_receipts_user_idx
  on public.family_receipts (user_id);

create table if not exists public.family_reactions (
  message_id uuid not null references public.family_messages (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  emoji text check (emoji is null or emoji in ('❤️', '😂', '👍', '🙏', '😢')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (message_id, user_id)
);

-- RLS on with no direct policies; privileges revoked. RPCs are the only door.
-- Helpers come after the tables: they read them and use their row types.
create or replace function family_private.require_uid()
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'family_auth_required' using errcode = 'P0001';
  end if;
  return v_uid;
end;
$$;

create or replace function family_private.ensure_profile(p_uid uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text;
begin
  if exists (select 1 from public.family_profiles where user_id = p_uid) then
    return;
  end if;
  select
    coalesce(
      nullif(btrim(raw_user_meta_data->>'display_name'), ''),
      nullif(split_part(coalesce(email, ''), '@', 1), ''),
      'Family member'
    )
  into v_name
  from auth.users
  where id = p_uid;

  v_name := left(coalesce(nullif(btrim(v_name), ''), 'Family member'), 60);
  insert into public.family_profiles (user_id, display_name)
  values (p_uid, v_name)
  on conflict (user_id) do nothing;
end;
$$;

create or replace function family_private.context_for(p_uid uuid)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'user', jsonb_build_object(
      'id', u.id,
      'email', u.email,
      'displayName', p.display_name
    ),
    'family', case
      when m.family_id is null then null
      else jsonb_build_object(
        'id', f.id,
        'name', f.name,
        'createdAt', f.created_at,
        'members', coalesce((
          select jsonb_agg(
            jsonb_build_object(
              'userId', fm.user_id,
              'displayName', fp.display_name,
              'role', fm.role,
              'joinedAt', fm.joined_at
            )
            order by fm.joined_at asc, fm.user_id asc
          )
          from public.family_members fm
          join public.family_profiles fp on fp.user_id = fm.user_id
          where fm.family_id = m.family_id
        ), '[]'::jsonb)
      )
    end
  )
  from auth.users u
  join public.family_profiles p on p.user_id = u.id
  left join public.family_members m on m.user_id = u.id
  left join public.family_families f on f.id = m.family_id
  where u.id = p_uid;
$$;

create or replace function family_private.device_row(d public.family_devices)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'device_id', d.device_id,
    'user_id', d.user_id,
    'key_id', d.key_id,
    'public_jwk', d.public_jwk,
    'label', d.label,
    'created_at', d.created_at,
    'last_seen_at', d.last_seen_at,
    'revoked_at', d.revoked_at
  );
$$;

revoke all on function family_private.require_uid() from public, anon, authenticated;
revoke all on function family_private.ensure_profile(uuid) from public, anon, authenticated;
revoke all on function family_private.context_for(uuid) from public, anon, authenticated;
revoke all on function family_private.device_row(public.family_devices) from public, anon, authenticated;

alter table public.family_profiles enable row level security;
alter table public.family_families enable row level security;
alter table public.family_members enable row level security;
alter table public.family_invites enable row level security;
alter table public.family_devices enable row level security;
alter table public.family_messages enable row level security;
alter table public.family_envelopes enable row level security;
alter table public.family_receipts enable row level security;
alter table public.family_reactions enable row level security;

revoke all on table public.family_profiles from public, anon, authenticated;
revoke all on table public.family_families from public, anon, authenticated;
revoke all on table public.family_members from public, anon, authenticated;
revoke all on table public.family_invites from public, anon, authenticated;
revoke all on table public.family_devices from public, anon, authenticated;
revoke all on table public.family_messages from public, anon, authenticated;
revoke all on table public.family_envelopes from public, anon, authenticated;
revoke all on table public.family_receipts from public, anon, authenticated;
revoke all on table public.family_reactions from public, anon, authenticated;

-- ── Identity & family RPCs ──────────────────────────────────────────────────

create or replace function public.family_my_context()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_context jsonb;
begin
  v_uid := family_private.require_uid();
  perform family_private.ensure_profile(v_uid);
  v_context := family_private.context_for(v_uid);
  if v_context is null then
    raise exception 'family_auth_required' using errcode = 'P0001';
  end if;
  return v_context;
end;
$$;

create or replace function public.family_create_family(
  p_name text,
  p_display_name text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_name text;
  v_display text;
  v_family_id uuid;
begin
  v_uid := family_private.require_uid();
  perform family_private.ensure_profile(v_uid);
  perform 1 from public.family_profiles where user_id = v_uid for update;

  v_name := btrim(coalesce(p_name, ''));
  if char_length(v_name) < 1 or char_length(v_name) > 60 then
    raise exception 'invalid_family_name' using errcode = 'P0001';
  end if;

  if p_display_name is not null then
    v_display := btrim(p_display_name);
    if char_length(v_display) < 1 or char_length(v_display) > 60 then
      raise exception 'invalid_display_name' using errcode = 'P0001';
    end if;
    update public.family_profiles
      set display_name = v_display, updated_at = now()
      where user_id = v_uid;
  end if;

  if exists (select 1 from public.family_members where user_id = v_uid) then
    raise exception 'already_in_family' using errcode = 'P0001';
  end if;

  insert into public.family_families (name, created_by)
  values (v_name, v_uid)
  returning id into v_family_id;

  insert into public.family_members (user_id, family_id, role)
  values (v_uid, v_family_id, 'owner');

  return family_private.context_for(v_uid);
end;
$$;

create or replace function public.family_update_display_name(p_display_name text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_display text;
begin
  v_uid := family_private.require_uid();
  perform family_private.ensure_profile(v_uid);
  v_display := btrim(coalesce(p_display_name, ''));
  if char_length(v_display) < 1 or char_length(v_display) > 60 then
    raise exception 'invalid_display_name' using errcode = 'P0001';
  end if;
  update public.family_profiles
    set display_name = v_display, updated_at = now()
    where user_id = v_uid;
  return family_private.context_for(v_uid);
end;
$$;

-- ── Invite RPCs ─────────────────────────────────────────────────────────────

create or replace function public.family_create_invite(
  p_token_hash text,
  p_expires_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_family_id uuid;
  v_role text;
  v_id uuid;
  v_created_at timestamptz;
  v_active integer;
begin
  v_uid := family_private.require_uid();
  select family_id, role into v_family_id, v_role
    from public.family_members where user_id = v_uid;
  if v_family_id is null then
    raise exception 'not_in_family' using errcode = 'P0001';
  end if;
  if v_role <> 'owner' then
    raise exception 'not_family_owner' using errcode = 'P0001';
  end if;
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid_request' using errcode = 'P0001';
  end if;
  if p_expires_at is null or p_expires_at <= now() or p_expires_at > now() + interval '10081 minutes' then
    raise exception 'invalid_request' using errcode = 'P0001';
  end if;

  select count(*) into v_active
    from public.family_invites
    where family_id = v_family_id
      and used_at is null
      and revoked_at is null
      and expires_at > now();
  if v_active >= 20 then
    raise exception 'invite_limit' using errcode = 'P0001';
  end if;

  insert into public.family_invites (family_id, token_hash, created_by, expires_at)
  values (v_family_id, p_token_hash, v_uid, p_expires_at)
  returning id, created_at into v_id, v_created_at;

  return jsonb_build_object(
    'id', v_id,
    'createdAt', v_created_at,
    'expiresAt', p_expires_at
  );
end;
$$;

create or replace function public.family_list_invites()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_family_id uuid;
  v_result jsonb;
begin
  v_uid := family_private.require_uid();
  select family_id into v_family_id from public.family_members where user_id = v_uid;
  if v_family_id is null then
    raise exception 'not_in_family' using errcode = 'P0001';
  end if;
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', i.id,
      'createdAt', i.created_at,
      'expiresAt', i.expires_at,
      'usedAt', i.used_at,
      'revokedAt', i.revoked_at,
      'createdBy', i.created_by
    )
    order by i.created_at desc
  ), '[]'::jsonb)
  into v_result
  from (
    select * from public.family_invites
    where family_id = v_family_id
    order by created_at desc
    limit 50
  ) i;
  return v_result;
end;
$$;

create or replace function public.family_revoke_invite(p_invite_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_family_id uuid;
  v_role text;
  v_row public.family_invites%rowtype;
begin
  v_uid := family_private.require_uid();
  select family_id, role into v_family_id, v_role
    from public.family_members where user_id = v_uid;
  if v_family_id is null then
    raise exception 'not_in_family' using errcode = 'P0001';
  end if;
  if v_role <> 'owner' then
    raise exception 'not_family_owner' using errcode = 'P0001';
  end if;
  if p_invite_id is null then
    raise exception 'invalid_request' using errcode = 'P0001';
  end if;

  select * into v_row from public.family_invites
    where id = p_invite_id and family_id = v_family_id
    for update;
  if not found then
    raise exception 'invite_invalid' using errcode = 'P0001';
  end if;
  if v_row.used_at is null and v_row.revoked_at is null then
    update public.family_invites
      set revoked_at = now()
      where id = p_invite_id
      returning * into v_row;
  end if;
  return jsonb_build_object(
    'id', v_row.id,
    'revokedAt', v_row.revoked_at
  );
end;
$$;

create or replace function public.family_accept_invite(
  p_token_hash text,
  p_display_name text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_invite public.family_invites%rowtype;
  v_display text;
  v_count integer;
begin
  v_uid := family_private.require_uid();
  perform family_private.ensure_profile(v_uid);
  perform 1 from public.family_profiles where user_id = v_uid for update;

  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'invite_invalid' using errcode = 'P0001';
  end if;

  select * into v_invite from public.family_invites
    where token_hash = p_token_hash
    for update;
  if not found then
    raise exception 'invite_invalid' using errcode = 'P0001';
  end if;
  if v_invite.revoked_at is not null then
    raise exception 'invite_revoked' using errcode = 'P0001';
  end if;
  if v_invite.used_at is not null then
    raise exception 'invite_used' using errcode = 'P0001';
  end if;
  if v_invite.expires_at <= now() then
    raise exception 'invite_expired' using errcode = 'P0001';
  end if;

  if exists (select 1 from public.family_members where user_id = v_uid) then
    raise exception 'already_in_family' using errcode = 'P0001';
  end if;

  perform 1 from public.family_families where id = v_invite.family_id for update;
  select count(*) into v_count
    from public.family_members where family_id = v_invite.family_id;
  if v_count >= 8 then
    raise exception 'family_full' using errcode = 'P0001';
  end if;

  if p_display_name is not null then
    v_display := btrim(p_display_name);
    if char_length(v_display) < 1 or char_length(v_display) > 60 then
      raise exception 'invalid_display_name' using errcode = 'P0001';
    end if;
    update public.family_profiles
      set display_name = v_display, updated_at = now()
      where user_id = v_uid;
  end if;

  insert into public.family_members (user_id, family_id, role)
  values (v_uid, v_invite.family_id, 'member');

  update public.family_invites
    set used_at = now(), used_by = v_uid
    where id = v_invite.id;

  return family_private.context_for(v_uid);
end;
$$;

-- ── Device RPCs ─────────────────────────────────────────────────────────────

create or replace function public.family_register_device(
  p_device_id uuid,
  p_key_id text,
  p_public_jwk jsonb,
  p_label text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_family_id uuid;
  v_label text;
  v_jwk jsonb;
  v_row public.family_devices%rowtype;
  v_count integer;
begin
  v_uid := family_private.require_uid();
  perform family_private.ensure_profile(v_uid);
  select family_id into v_family_id from public.family_members where user_id = v_uid;
  if v_family_id is null then
    raise exception 'not_in_family' using errcode = 'P0001';
  end if;
  if p_device_id is null then
    raise exception 'invalid_request' using errcode = 'P0001';
  end if;
  if p_key_id is null or p_key_id !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid_request' using errcode = 'P0001';
  end if;
  v_label := btrim(coalesce(p_label, ''));
  if char_length(v_label) < 1 or char_length(v_label) > 60 then
    raise exception 'invalid_request' using errcode = 'P0001';
  end if;
  if p_public_jwk is null
     or jsonb_typeof(p_public_jwk) <> 'object'
     or p_public_jwk->>'kty' is distinct from 'EC'
     or p_public_jwk->>'crv' is distinct from 'P-256'
     or coalesce(p_public_jwk->>'x', '') !~ '^[A-Za-z0-9_-]{43}$'
     or coalesce(p_public_jwk->>'y', '') !~ '^[A-Za-z0-9_-]{43}$'
     or (p_public_jwk ? 'd')
     or (select count(*) from jsonb_object_keys(p_public_jwk)) <> 4 then
    raise exception 'invalid_request' using errcode = 'P0001';
  end if;
  v_jwk := jsonb_build_object(
    'kty', 'EC',
    'crv', 'P-256',
    'x', p_public_jwk->>'x',
    'y', p_public_jwk->>'y'
  );

  select * into v_row from public.family_devices
    where device_id = p_device_id
    for update;
  if found then
    if v_row.user_id <> v_uid then
      raise exception 'device_conflict' using errcode = 'P0001';
    end if;
    if v_row.revoked_at is not null then
      raise exception 'device_revoked' using errcode = 'P0001';
    end if;
    if v_row.key_id <> p_key_id or v_row.public_jwk <> v_jwk then
      raise exception 'device_key_mismatch' using errcode = 'P0001';
    end if;
    update public.family_devices
      set label = v_label, last_seen_at = now()
      where device_id = p_device_id
      returning * into v_row;
    return family_private.device_row(v_row);
  end if;

  select count(*) into v_count
    from public.family_devices
    where user_id = v_uid and revoked_at is null;
  if v_count >= 6 then
    raise exception 'too_many_devices' using errcode = 'P0001';
  end if;

  insert into public.family_devices (
    device_id, user_id, key_id, public_jwk, label, last_seen_at
  )
  values (
    p_device_id, v_uid, p_key_id, v_jwk, v_label, now()
  )
  returning * into v_row;

  return family_private.device_row(v_row);
end;
$$;

create or replace function public.family_list_devices()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_family_id uuid;
  v_result jsonb;
begin
  v_uid := family_private.require_uid();
  select family_id into v_family_id from public.family_members where user_id = v_uid;
  if v_family_id is null then
    return '[]'::jsonb;
  end if;
  select coalesce(jsonb_agg(family_private.device_row(d) order by d.created_at asc, d.device_id asc), '[]'::jsonb)
  into v_result
  from public.family_devices d
  where d.user_id in (
    select fm.user_id from public.family_members fm where fm.family_id = v_family_id
  );
  return v_result;
end;
$$;

create or replace function public.family_revoke_device(p_device_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_device public.family_devices%rowtype;
  v_caller public.family_members%rowtype;
  v_target public.family_members%rowtype;
begin
  v_uid := family_private.require_uid();
  if p_device_id is null then
    raise exception 'invalid_request' using errcode = 'P0001';
  end if;
  select * into v_device from public.family_devices
    where device_id = p_device_id
    for update;
  if not found then
    raise exception 'device_not_registered' using errcode = 'P0001';
  end if;

  select * into v_caller from public.family_members where user_id = v_uid;
  if v_device.user_id <> v_uid then
    select * into v_target from public.family_members where user_id = v_device.user_id;
    if v_caller.family_id is null
       or v_target.family_id is distinct from v_caller.family_id
       or v_caller.role <> 'owner' then
      raise exception 'not_family_owner' using errcode = 'P0001';
    end if;
  end if;

  update public.family_devices
    set revoked_at = coalesce(revoked_at, now())
    where device_id = p_device_id
    returning * into v_device;
  return family_private.device_row(v_device);
end;
$$;

-- ── Messaging RPCs ──────────────────────────────────────────────────────────

create or replace function public.family_send_message(
  p_id uuid,
  p_sender_device_id uuid,
  p_reply_to_id uuid,
  p_envelopes jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_family_id uuid;
  v_device public.family_devices%rowtype;
  v_existing public.family_messages%rowtype;
  v_envelope jsonb;
  v_count integer;
  v_seen uuid[] := array[]::uuid[];
  v_recipient uuid;
  v_recipient_device uuid;
  v_key_id text;
  v_created_at timestamptz;
begin
  v_uid := family_private.require_uid();
  perform family_private.ensure_profile(v_uid);
  select family_id into v_family_id from public.family_members where user_id = v_uid;
  if v_family_id is null then
    raise exception 'not_in_family' using errcode = 'P0001';
  end if;
  if p_id is null or p_sender_device_id is null then
    raise exception 'invalid_request' using errcode = 'P0001';
  end if;

  select * into v_device from public.family_devices
    where device_id = p_sender_device_id
    for update;
  if not found or v_device.user_id <> v_uid then
    raise exception 'device_not_registered' using errcode = 'P0001';
  end if;
  if v_device.revoked_at is not null then
    raise exception 'device_revoked' using errcode = 'P0001';
  end if;
  update public.family_devices set last_seen_at = now() where device_id = p_sender_device_id;

  select * into v_existing from public.family_messages where id = p_id;
  if found then
    if v_existing.sender_id = v_uid and v_existing.sender_device_id = p_sender_device_id then
      return jsonb_build_object(
        'id', v_existing.id,
        'createdAt', v_existing.created_at,
        'inserted', false
      );
    end if;
    raise exception 'message_id_conflict' using errcode = 'P0001';
  end if;

  if p_envelopes is null
     or jsonb_typeof(p_envelopes) <> 'array'
     or jsonb_array_length(p_envelopes) < 1
     or jsonb_array_length(p_envelopes) > 64 then
    raise exception 'invalid_envelopes' using errcode = 'P0001';
  end if;

  if p_reply_to_id is not null then
    if not exists (
      select 1 from public.family_messages
      where id = p_reply_to_id and family_id = v_family_id
    ) then
      raise exception 'reply_not_found' using errcode = 'P0001';
    end if;
  end if;

  for v_envelope in select value from jsonb_array_elements(p_envelopes) loop
    if jsonb_typeof(v_envelope) <> 'object'
       or (v_envelope->>'v') is distinct from '1' then
      raise exception 'invalid_envelopes' using errcode = 'P0001';
    end if;
    begin
      v_recipient := (v_envelope->>'recipientUserId')::uuid;
      v_recipient_device := (v_envelope->>'recipientDeviceId')::uuid;
    exception when others then
      raise exception 'invalid_envelopes' using errcode = 'P0001';
    end;
    v_key_id := v_envelope->>'recipientKeyId';
    if v_recipient is null or v_recipient_device is null then
      raise exception 'invalid_envelopes' using errcode = 'P0001';
    end if;
    if v_recipient_device = any(v_seen) then
      raise exception 'invalid_envelopes' using errcode = 'P0001';
    end if;
    v_seen := array_append(v_seen, v_recipient_device);

    if v_key_id is null or v_key_id !~ '^[0-9a-f]{64}$'
       or coalesce(v_envelope->>'salt', '') !~ '^[A-Za-z0-9_-]{43}$'
       or coalesce(v_envelope->>'iv', '') !~ '^[A-Za-z0-9_-]{16}$'
       or coalesce(v_envelope->>'ciphertext', '') !~ '^[A-Za-z0-9_-]+$'
       or char_length(coalesce(v_envelope->>'ciphertext', '')) not between 16 and 48000
       or jsonb_typeof(v_envelope->'ephemeralPublicKey') is distinct from 'object'
       or (v_envelope->'ephemeralPublicKey'->>'kty') is distinct from 'EC'
       or (v_envelope->'ephemeralPublicKey'->>'crv') is distinct from 'P-256'
       or coalesce(v_envelope->'ephemeralPublicKey'->>'x', '') !~ '^[A-Za-z0-9_-]{43}$'
       or coalesce(v_envelope->'ephemeralPublicKey'->>'y', '') !~ '^[A-Za-z0-9_-]{43}$'
       or (v_envelope->'ephemeralPublicKey' ? 'd') then
      raise exception 'invalid_envelopes' using errcode = 'P0001';
    end if;

    if not exists (
      select 1 from public.family_members
      where family_id = v_family_id and user_id = v_recipient
    ) then
      raise exception 'invalid_envelopes' using errcode = 'P0001';
    end if;

    select * into v_device from public.family_devices
      where device_id = v_recipient_device;
    if not found
       or v_device.user_id <> v_recipient
       or v_device.revoked_at is not null
       or v_device.key_id <> v_key_id then
      raise exception 'recipient_changed' using errcode = 'P0001';
    end if;
  end loop;

  insert into public.family_messages (id, family_id, sender_id, sender_device_id, reply_to_id)
  values (p_id, v_family_id, v_uid, p_sender_device_id, p_reply_to_id)
  returning created_at into v_created_at;

  for v_envelope in select value from jsonb_array_elements(p_envelopes) loop
    insert into public.family_envelopes (
      message_id,
      recipient_user_id,
      recipient_device_id,
      recipient_key_id,
      version,
      ephemeral_public_key,
      salt,
      iv,
      ciphertext
    )
    values (
      p_id,
      (v_envelope->>'recipientUserId')::uuid,
      (v_envelope->>'recipientDeviceId')::uuid,
      v_envelope->>'recipientKeyId',
      1,
      v_envelope->'ephemeralPublicKey',
      v_envelope->>'salt',
      v_envelope->>'iv',
      v_envelope->>'ciphertext'
    );
  end loop;

  return jsonb_build_object(
    'id', p_id,
    'createdAt', v_created_at,
    'inserted', true
  );
end;
$$;

create or replace function public.family_fetch_messages(
  p_since timestamptz default null,
  p_limit integer default 200
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_family_id uuid;
  v_limit integer;
  v_result jsonb;
begin
  v_uid := family_private.require_uid();
  perform family_private.ensure_profile(v_uid);
  select family_id into v_family_id from public.family_members where user_id = v_uid;
  if v_family_id is null then
    return jsonb_build_object(
      'messages', '[]'::jsonb,
      'receipts', '[]'::jsonb,
      'reactions', '[]'::jsonb,
      'serverTime', now()
    );
  end if;

  v_limit := least(greatest(coalesce(p_limit, 200), 1), 200);

  with candidates as (
    select
      m.*,
      row_number() over (order by m.created_at desc, m.id desc) as rn_desc,
      row_number() over (order by m.created_at asc, m.id asc) as rn_asc
    from public.family_messages m
    where m.family_id = v_family_id
      and (
        p_since is null
        or m.created_at >= p_since
        or exists (
          select 1 from public.family_receipts r2
          where r2.message_id = m.id and r2.updated_at >= p_since
        )
        or exists (
          select 1 from public.family_reactions x2
          where x2.message_id = m.id and x2.updated_at >= p_since
        )
      )
  ),
  picked as (
    select id, family_id, sender_id, sender_device_id, reply_to_id, created_at
    from candidates
    where (p_since is null and rn_desc <= v_limit)
       or (p_since is not null and rn_asc <= v_limit)
  ),
  ordered as (
    select * from picked order by created_at asc, id asc
  ),
  env as (
    select
      e.message_id,
      jsonb_agg(
        jsonb_build_object(
          'v', e.version,
          'recipient_user_id', e.recipient_user_id,
          'recipient_device_id', e.recipient_device_id,
          'recipient_key_id', e.recipient_key_id,
          'ephemeral_public_key', e.ephemeral_public_key,
          'salt', e.salt,
          'iv', e.iv,
          'ciphertext', e.ciphertext
        )
        order by e.recipient_device_id
      ) as envelopes
    from public.family_envelopes e
    where e.message_id in (select id from picked)
      and e.recipient_user_id = v_uid
    group by e.message_id
  )
  select jsonb_build_object(
    'messages', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', o.id,
          'familyId', o.family_id,
          'senderId', o.sender_id,
          'senderDeviceId', o.sender_device_id,
          'createdAt', o.created_at,
          'replyToId', o.reply_to_id,
          'envelopes', coalesce(env.envelopes, '[]'::jsonb)
        )
        order by o.created_at asc, o.id asc
      )
      from ordered o
      left join env on env.message_id = o.id
    ), '[]'::jsonb),
    'receipts', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'messageId', r.message_id,
          'userId', r.user_id,
          'deliveredAt', r.delivered_at,
          'readAt', r.read_at
        )
        order by r.message_id, r.user_id
      )
      from public.family_receipts r
      where r.message_id in (select id from picked)
    ), '[]'::jsonb),
    'reactions', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'messageId', x.message_id,
          'userId', x.user_id,
          'emoji', x.emoji
        )
        order by x.message_id, x.user_id
      )
      from public.family_reactions x
      where x.message_id in (select id from picked)
        and x.emoji is not null
    ), '[]'::jsonb),
    'serverTime', now()
  )
  into v_result;

  return v_result;
end;
$$;

create or replace function public.family_ack_messages(
  p_ids uuid[],
  p_read boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_family_id uuid;
  v_updated integer;
begin
  v_uid := family_private.require_uid();
  select family_id into v_family_id from public.family_members where user_id = v_uid;
  if v_family_id is null then
    raise exception 'not_in_family' using errcode = 'P0001';
  end if;
  if p_ids is null or array_length(p_ids, 1) is null
     or array_length(p_ids, 1) < 1 or array_length(p_ids, 1) > 200 then
    raise exception 'invalid_request' using errcode = 'P0001';
  end if;

  insert into public.family_receipts (message_id, user_id, delivered_at, read_at)
  select
    m.id,
    v_uid,
    now(),
    case when coalesce(p_read, false) then now() else null end
  from public.family_messages m
  where m.family_id = v_family_id
    and m.id = any(p_ids)
  on conflict (message_id, user_id) do update
    set delivered_at = coalesce(public.family_receipts.delivered_at, excluded.delivered_at),
        read_at = coalesce(public.family_receipts.read_at, excluded.read_at),
        updated_at = now();

  get diagnostics v_updated = row_count;
  return jsonb_build_object('updated', v_updated);
end;
$$;

create or replace function public.family_react_message(
  p_message_id uuid,
  p_emoji text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_family_id uuid;
begin
  v_uid := family_private.require_uid();
  select family_id into v_family_id from public.family_members where user_id = v_uid;
  if v_family_id is null then
    raise exception 'not_in_family' using errcode = 'P0001';
  end if;
  if p_message_id is null then
    raise exception 'invalid_request' using errcode = 'P0001';
  end if;
  if not exists (
    select 1 from public.family_messages
    where id = p_message_id and family_id = v_family_id
  ) then
    raise exception 'message_not_found' using errcode = 'P0001';
  end if;

  if p_emoji is not null and p_emoji not in ('❤️', '😂', '👍', '🙏', '😢') then
    raise exception 'invalid_reaction' using errcode = 'P0001';
  end if;

  insert into public.family_reactions (message_id, user_id, emoji)
  values (p_message_id, v_uid, p_emoji)
  on conflict (message_id, user_id) do update
    set emoji = excluded.emoji, updated_at = now();

  return jsonb_build_object('ok', true, 'emoji', p_emoji);
end;
$$;

-- ── Function privileges ─────────────────────────────────────────────────────

revoke all on function public.family_my_context() from public, anon;
revoke all on function public.family_create_family(text, text) from public, anon;
revoke all on function public.family_update_display_name(text) from public, anon;
revoke all on function public.family_create_invite(text, timestamptz) from public, anon;
revoke all on function public.family_list_invites() from public, anon;
revoke all on function public.family_revoke_invite(uuid) from public, anon;
revoke all on function public.family_accept_invite(text, text) from public, anon;
revoke all on function public.family_register_device(uuid, text, jsonb, text) from public, anon;
revoke all on function public.family_list_devices() from public, anon;
revoke all on function public.family_revoke_device(uuid) from public, anon;
revoke all on function public.family_send_message(uuid, uuid, uuid, jsonb) from public, anon;
revoke all on function public.family_fetch_messages(timestamptz, integer) from public, anon;
revoke all on function public.family_ack_messages(uuid[], boolean) from public, anon;
revoke all on function public.family_react_message(uuid, text) from public, anon;

grant execute on function public.family_my_context() to authenticated;
grant execute on function public.family_create_family(text, text) to authenticated;
grant execute on function public.family_update_display_name(text) to authenticated;
grant execute on function public.family_create_invite(text, timestamptz) to authenticated;
grant execute on function public.family_list_invites() to authenticated;
grant execute on function public.family_revoke_invite(uuid) to authenticated;
grant execute on function public.family_accept_invite(text, text) to authenticated;
grant execute on function public.family_register_device(uuid, text, jsonb, text) to authenticated;
grant execute on function public.family_list_devices() to authenticated;
grant execute on function public.family_revoke_device(uuid) to authenticated;
grant execute on function public.family_send_message(uuid, uuid, uuid, jsonb) to authenticated;
grant execute on function public.family_fetch_messages(timestamptz, integer) to authenticated;
grant execute on function public.family_ack_messages(uuid[], boolean) to authenticated;
grant execute on function public.family_react_message(uuid, text) to authenticated;
