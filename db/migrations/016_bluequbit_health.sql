-- Probe the last real worker claim without refreshing its timestamp or leasing
-- a job. CREATE OR REPLACE preserves the worker-only execute ACL from 012.
begin;
create or replace function qal.bluequbit_worker(action text, data jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if action = 'health' and data = '{}'::jsonb then
    return jsonb_build_object('online', exists(
      select 1 from qal_bq.heartbeat where last_seen > clock_timestamp() - interval '90 seconds'
    ));
  end if;
  if action is null or action not in ('claim','credential','mark','finish') then
    raise exception 'FORBIDDEN';
  end if;
  return qal_bq.dispatch(action, data);
end $$;
commit;
