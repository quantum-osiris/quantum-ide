-- The in-process engine is a different execution authority from the Python
-- sandbox. Never mark its output OSIRIS_NODE_BETA or infer it from user args.
begin;
set local lock_timeout='5s';

grant select(engine_id) on qal.cli_runs to qal_verifier;

-- The worker uses lease_simulation, computes locally with no I/O and completes
-- in the SAME short transaction. A disconnect rolls back the claim and quota.
create function qal.complete_builtin_simulation(job uuid, worker text, result jsonb)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare
  j qal.cli_job_queue;
  shots integer;
  elapsed integer := (result->>'duration_ms')::integer;
  permitted boolean;
  prior_actor text := current_setting('qal.actor',true);
  prior_memberships text := current_setting('qal.memberships',true);
begin
  select * into j from qal.cli_job_queue
    where id=job and status='running' and worker_id=worker and worker like 'neon-cli:%'
      and governance_tier=1 and command in ('compile','sim','inspect') and plugin_slug is null
    for update;
  if not found or not qal_bq.allowed(j.requested_by,j.org_id,j.workspace_id,null) then
    raise exception 'Job lease invalid' using errcode='55000';
  end if;
  shots := case when j.command='sim' then (j.args#>>'{argv,3}')::integer else 0 end;
  if (j.args#>>'{argv,0}'=j.command
      and j.args#>>'{input,sha256}'=encode(sha256(convert_to(j.args#>>'{input,content}','UTF8')),'hex')
      and shots between (case when j.command='sim' then 1 else 0 end) and 50000
      and elapsed >= 0
      and length(result->>'stdout') between 1 and 65536
      and result->>'artifact_sha256' ~ '^[a-f0-9]{64}$'
      and result->>'result_sha256' ~ '^[a-f0-9]{64}$') is not true then
    raise exception 'Invalid simulator receipt' using errcode='22023';
  end if;

  -- Use the existing monthly quota check with the actual, current membership.
  perform set_config('qal.actor',j.requested_by::text,true);
  perform set_config('qal.memberships',(
    select jsonb_build_object(j.org_id::text,m.role)::text from qal.organization_members m
      where m.org_id=j.org_id and m.user_id=j.requested_by),true);
  select allowed into permitted from qal.consume_org_quota(j.org_id,shots,elapsed,0);
  perform set_config('qal.actor',coalesce(prior_actor,''),true);
  perform set_config('qal.memberships',coalesce(prior_memberships,''),true);
  if permitted is not true then
    perform qal.simulation_progress(job,worker,'{"status":"dead_letter","error_message":"QUOTA_EXCEEDED"}'::jsonb);
    return false;
  end if;

  update qal.cli_job_queue set status='completed',exit_code=0,completed_at=clock_timestamp(),
    stdout_excerpt=left(result->>'stdout',8192),stderr_excerpt='',error_message=null,
    artifact_sha256=result->>'artifact_sha256' where id=j.id;
  -- Keep the complete, bounded output on the immutable run for parity, even
  -- when the queue's shorter display excerpt was truncated.
  insert into qal.cli_runs(id,org_id,workspace_id,project_id,actor_id,command,args,governance_tier,
    exit_code,stdout_excerpt,stderr_excerpt,artifact_sha256,evidence_class,hardware,engine_id,shots_used,duration_ms)
  values(j.id,j.org_id,j.workspace_id,j.project_id,j.requested_by,j.command,
    jsonb_build_object('argv',j.args->'argv','input_sha256',j.args#>>'{input,sha256}',
      'engine','BUILTIN_SERVER_SIMULATOR','result_sha256',result->>'result_sha256'),1,
    0,result->>'stdout','',result->>'artifact_sha256','SIMULATED',false,'BUILTIN_SERVER_SIMULATOR',shots,elapsed);
  return true;
end $$;
revoke all on function qal.complete_builtin_simulation(uuid,text,jsonb) from public,
  qal_app,qal_import,qal_bq_worker,qal_oauth_refresh,qal_verifier;
grant execute on function qal.complete_builtin_simulation(uuid,text,jsonb) to qal_worker;
commit;
