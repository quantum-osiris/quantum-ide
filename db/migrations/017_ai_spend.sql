-- PostgreSQL 15+ on Neon. Apply once after 006 as the migrator.
-- Site-wide daily spending cap for models paid from the Neon AI Gateway credit.
-- Each model call reserves its worst-case cost before it is sent and is settled
-- at its real cost afterwards. A call that never settles keeps its reservation,
-- so a crash or a dropped stream can only make the cap stricter.
-- Amounts are micro-dollars. The day is the UTC day on which the call started.
begin;
set local lock_timeout = '5s';

create table qal.ai_spend (
  id uuid primary key default gen_random_uuid(),
  day date not null,
  -- No foreign key: deleting an organization must not hand its spend back to today's cap.
  org_id uuid not null,
  actor_id uuid not null,
  model text not null check (char_length(model) between 1 and 120),
  reserved_micros bigint not null check (reserved_micros > 0),
  charged_micros bigint check (charged_micros >= 0),
  created_at timestamptz not null default now(),
  settled_at timestamptz
);
create index ai_spend_day on qal.ai_spend (day);
alter table qal.ai_spend enable row level security;
alter table qal.ai_spend force row level security;
revoke all on qal.ai_spend from public, qal_app, qal_import, qal_worker;

-- Returns the reservation, or null when it would take today's total past the cap.
create function qal.reserve_ai_spend(target_org uuid, p_model text, p_reserve bigint, p_cap bigint)
returns uuid
language plpgsql security definer set search_path=pg_catalog as $$
declare v_day date; v_used numeric; v_id uuid;
begin
  if not qal.allowed(target_org, true) or not qal.horus_eligible() then
    raise exception 'Organization access denied' using errcode = '42501';
  end if;
  if p_reserve is null or p_reserve <= 0 or p_cap is null or p_cap <= 0 then
    raise exception 'Reservation and cap must be positive' using errcode = '22023';
  end if;
  -- One reservation at a time across every server instance, until this transaction ends.
  perform pg_advisory_xact_lock(hashtextextended('qal.ai_spend', 0));
  v_day := (clock_timestamp() at time zone 'utc')::date;
  select coalesce(sum(coalesce(s.charged_micros, s.reserved_micros)), 0) into v_used
    from qal.ai_spend s where s.day = v_day;
  if v_used + p_reserve > p_cap then return null; end if;
  insert into qal.ai_spend (day, org_id, actor_id, model, reserved_micros)
    values (v_day, target_org, qal.actor(), p_model, p_reserve) returning id into v_id;
  return v_id;
end $$;

-- Replaces a reservation with the real cost, once, for the user who made it.
create function qal.settle_ai_spend(p_id uuid, p_charged bigint) returns boolean
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if p_charged is null or p_charged < 0 then
    raise exception 'Charge must be non-negative' using errcode = '22023';
  end if;
  update qal.ai_spend set charged_micros = p_charged, settled_at = clock_timestamp()
    where id = p_id and actor_id = qal.actor() and charged_micros is null;
  return found;
end $$;

revoke all on function qal.reserve_ai_spend(uuid, text, bigint, bigint), qal.settle_ai_spend(uuid, bigint)
  from public, qal_import, qal_worker;
grant execute on function qal.reserve_ai_spend(uuid, text, bigint, bigint), qal.settle_ai_spend(uuid, bigint)
  to qal_app;
commit;
