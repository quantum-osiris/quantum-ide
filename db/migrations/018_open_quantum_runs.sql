-- Open Quantum runs for one bound workspace owner. Apply once after 012 with
-- the same migrator. 017 is reserved by a parallel change and is not needed here.
-- No provider key, bearer token, presigned URL or circuit text is stored. The
-- web server makes every provider call outside these transactions.
begin;
set local lock_timeout = '5s';

create schema qal_oq;
revoke all on schema qal_oq from public, qal_import, qal_app, qal_worker, qal_bq_worker;

create table qal_oq.runs (
  id uuid primary key,
  org_id uuid not null,
  workspace_id uuid not null references qal.workspaces(id) on delete cascade,
  user_id uuid not null,
  provider_org text not null check (provider_org ~ '^[A-Za-z0-9._:-]{1,160}$'),
  -- Exactly the fields that the provider returned for the selected device class.
  backend jsonb not null check ((jsonb_typeof(backend)='object'
    and backend ?& array['id','name','shortCode','type']
    and backend - array['id','name','shortCode','type'] = '{}'::jsonb
    and lower(backend->>'type') in ('qpu','simulator')) is true),
  -- Never set from a request. Only a device class the provider calls a QPU is hardware.
  hardware boolean generated always as (lower(backend->>'type')='qpu') stored,
  configuration jsonb not null check (jsonb_typeof(configuration)='object' and octet_length(configuration::text)<=8192),
  shots integer not null check (shots between 1 and 4096),
  qubits integer not null check (qubits between 1 and 12),
  source_sha256 text not null check (source_sha256 ~ '^[a-f0-9]{64}$'),
  qasm_sha256 text not null check (qasm_sha256 ~ '^[a-f0-9]{64}$'),
  submitted_sha256 text not null check (submitted_sha256 ~ '^[a-f0-9]{64}$'),
  status text not null default 'preparing' check (status in
    ('preparing','quoted','submitting','active','cancelling','completed','failed','cancelled','expired','review')),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  preparation_id text unique check (preparation_id ~ '^[A-Za-z0-9._:-]{1,160}$'),
  quote jsonb check (octet_length(quote::text)<=65536),
  quote_sha256 text check (quote_sha256 ~ '^[a-f0-9]{64}$'),
  approval_id uuid unique,
  approved_at timestamptz,
  plan jsonb,
  plan_sha256 text check (plan_sha256 ~ '^[a-f0-9]{64}$'),
  charged_month date,
  credits numeric check (credits between 0 and 1000000),
  credits_used numeric check (credits_used >= 0),
  credit_state text not null default 'none' check (credit_state in ('none','reserved','held','settled','released')),
  provider_job_id text unique check (provider_job_id ~ '^[A-Za-z0-9._:-]{1,160}$'),
  provider_status text check (provider_status ~ '^[A-Za-z_ -]{1,40}$'),
  cancel_requested boolean not null default false,
  result jsonb check (octet_length(result::text)<=1048576),
  error text check (error ~ '^[A-Z_]{1,48}$'),
  foreign key (org_id,user_id) references qal.organization_members(org_id,user_id) on delete cascade,
  check ((quote is null)=(quote_sha256 is null)),
  check (num_nonnulls(approval_id,approved_at,plan,plan_sha256,charged_month,credits) in (0,6)),
  check ((approval_id is null)=(credit_state='none')),
  check (status not in ('submitting','active','cancelling','completed','review') or approval_id is not null),
  check (status not in ('active','cancelling','completed') or provider_job_id is not null),
  check (status<>'completed' or result is not null)
);
create index runs_history on qal_oq.runs (org_id,workspace_id,user_id,created_at desc);
create index runs_month on qal_oq.runs (org_id,workspace_id,charged_month) where charged_month is not null;
alter table qal_oq.runs enable row level security;
alter table qal_oq.runs force row level security;
create policy dispatch on qal_oq.runs to current_user using (true) with check (true);
revoke all on qal_oq.runs from public, qal_import, qal_app, qal_worker, qal_bq_worker;

create function qal_oq.display(r qal_oq.runs) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object(
    'id',r.id,'status',r.status,'providerOrg',r.provider_org,'backend',r.backend,'hardware',r.hardware,
    'configuration',r.configuration,'shots',r.shots,'qubits',r.qubits,'sourceSha256',r.source_sha256,
    'qasmSha256',r.qasm_sha256,'submittedSha256',r.submitted_sha256,'createdAt',r.created_at,
    'expiresAt',r.expires_at,'preparationId',r.preparation_id,'quote',r.quote,'quoteSha256',r.quote_sha256,
    'approvalId',r.approval_id,'approvedAt',r.approved_at,'plan',r.plan,'planSha256',r.plan_sha256,
    'credits',r.credits,'creditsUsed',r.credits_used,'creditState',r.credit_state,
    'providerJobId',r.provider_job_id,'providerStatus',r.provider_status,
    'cancelRequested',r.cancel_requested,'result',r.result,'error',r.error)
$$;

-- Return the shot reservation once, only when the provider holds no job.
create function qal_oq.release_shots(r qal_oq.runs) returns void
language plpgsql security invoker set search_path='' as $$
begin
  update qal.org_usage_ledger set shots_used=shots_used-r.shots, updated_at=clock_timestamp()
    where org_id=r.org_id and period_month=r.charged_month and shots_used>=r.shots;
  if not found then raise exception 'LEDGER_MISMATCH'; end if;
end $$;

create function qal_oq.dispatch(p_action text, d jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
  u uuid; o uuid; w uuid; jid uuid; aid uuid;
  t timestamptz; m date;
  r qal_oq.runs;
  amount numeric; cap numeric; spent numeric;
  quota bigint;
  outcome text;
  fresh boolean := false;
  history jsonb;
begin
  if jsonb_typeof(d) is distinct from 'object' or octet_length(d::text)>1500000 then raise exception 'INVALID_REQUEST'; end if;
  u:=(d->>'userId')::uuid; o:=(d->>'orgId')::uuid; w:=(d->>'workspaceId')::uuid; jid:=(d->>'jobId')::uuid;
  -- Membership is rechecked for every step, including after a provider reply.
  if not qal_bq.allowed(u,o,w,null) or not exists (select 1 from qal.horus_memberships h
      where h.user_id=u and h.org_id=o and h.workspace_id=w and h.role in ('owner','admin')) then
    raise exception 'FORBIDDEN';
  end if;
  -- Serialize approvals so that two of them cannot share the last of a cap.
  perform pg_advisory_xact_lock(1129337154, 2);
  t:=clock_timestamp();
  update qal_oq.runs set status='expired', error=coalesce(error,'PREVIEW_EXPIRED')
    where org_id=o and workspace_id=w and status in ('preparing','quoted') and expires_at<=t;
  -- A server that stopped after the marker leaves an unknown outcome, never a retry.
  update qal_oq.runs set status='review', credit_state='held', error='SUBMISSION_UNCERTAIN'
    where org_id=o and workspace_id=w and status='submitting' and approved_at<=t-interval '120 seconds';

  if p_action='create' then
    select * into r from qal_oq.runs where id=jid;
    if found then
      if r.user_id<>u or r.org_id<>o or r.workspace_id<>w or r.shots is distinct from (d->>'shots')::integer
         or r.source_sha256 is distinct from d->>'sourceSha256' or r.backend is distinct from d->'backend'
         or r.configuration is distinct from d->'configuration' or r.submitted_sha256 is distinct from d->>'submittedSha256'
        then raise exception 'IDEMPOTENCY_CONFLICT'; end if;
    else
      if (select count(*) from qal_oq.runs where org_id=o and workspace_id=w and status in ('preparing','quoted'))>=8
        then raise exception 'QUOTA_EXCEEDED'; end if;
      insert into qal_oq.runs(id,org_id,workspace_id,user_id,provider_org,backend,configuration,shots,qubits,
          source_sha256,qasm_sha256,submitted_sha256,expires_at)
        values (jid,o,w,u,d->>'providerOrg',d->'backend',d->'configuration',(d->>'shots')::integer,(d->>'qubits')::integer,
          d->>'sourceSha256',d->>'qasmSha256',d->>'submittedSha256',t+interval '10 minutes') returning * into r;
      fresh:=true;
    end if;
  elsif p_action<>'list' then
    select * into r from qal_oq.runs where id=jid and user_id=u and org_id=o and workspace_id=w for update;
    if not found then raise exception 'JOB_NOT_FOUND'; end if;
  end if;

  if p_action in ('create','list','get') then
    null;
  elsif p_action='prepared' then
    if r.status<>'preparing' or r.preparation_id is not null then raise exception 'INVALID_STATE'; end if;
    update qal_oq.runs set preparation_id=d->>'preparationId' where id=jid;
  elsif p_action='quoted' then
    -- A concurrent poll that read the same quote is harmless. The first one stands.
    if r.status='quoted' and r.quote_sha256=d->>'quoteSha256' then null;
    elsif r.status<>'preparing' or r.preparation_id is null or d->>'quoteSha256' is null then raise exception 'INVALID_STATE';
    else update qal_oq.runs set status='quoted',quote=d->'quote',quote_sha256=d->>'quoteSha256',
      expires_at=t+interval '10 minutes' where id=jid;
    end if;
  elsif p_action='drop' then
    -- Nothing has been submitted. Covers a refusal, a changed quote and a person's cancel.
    outcome:=d->>'outcome';
    if r.status not in ('preparing','quoted') or outcome is null or outcome not in ('failed','cancelled','expired')
      then raise exception 'INVALID_STATE'; end if;
    update qal_oq.runs set status=outcome,error=d->>'error' where id=jid;
  elsif p_action='mark' then
    aid:=(d->>'approvalId')::uuid; amount:=(d->>'credits')::numeric; cap:=(d->>'monthlyCap')::numeric;
    if aid is null or amount is null or cap is null or jsonb_typeof(d->'plan') is distinct from 'object'
      then raise exception 'INVALID_REQUEST'; end if;
    if r.status<>'quoted' then raise exception 'INVALID_STATE'; end if;
    if r.quote_sha256 is distinct from d->>'quoteSha256' or d->'plan'->>'jobId' is distinct from jid::text
       or (d->'plan'->>'credits')::numeric is distinct from amount
       or d->'plan'->>'quoteSha256' is distinct from r.quote_sha256 then raise exception 'STALE_INPUT'; end if;
    if exists(select 1 from qal_oq.runs where org_id=o and workspace_id=w and status='review')
      then raise exception 'REVIEW_REQUIRED'; end if;
    m:=date_trunc('month',t at time zone 'UTC')::date;
    -- Released amounts are ones the provider refunds: a failed, cancelled or never-created job.
    select coalesce(sum(greatest(credits,coalesce(credits_used,0))),0) into spent from qal_oq.runs
      where org_id=o and workspace_id=w and charged_month=m and credit_state<>'released';
    if amount>0 and spent+amount>cap then raise exception 'BUDGET_EXCEEDED'; end if;
    -- The token's jti is consumed in the same transaction as the marker.
    if (d->>'approvalExpiresAt')::timestamptz<=t or (d->>'approvalExpiresAt')::timestamptz>t+interval '15 minutes'
      then raise exception 'PREVIEW_EXPIRED'; end if;
    insert into qal.approval_tokens_used(jti,org_id,user_id,command,args_hash,expires_at)
      values (aid,o,u,'horus.open-quantum',d->>'planSha256',(d->>'approvalExpiresAt')::timestamptz);
    select monthly_shot_quota into quota from qal.organizations where id=o for share;
    insert into qal.org_usage_ledger(org_id,period_month) values(o,m) on conflict(org_id,period_month) do nothing;
    update qal.org_usage_ledger set shots_used=shots_used+r.shots,requests_count=requests_count+1,updated_at=t
      where org_id=o and period_month=m and shots_used+r.shots<=quota;
    if not found then raise exception 'QUOTA_EXCEEDED'; end if;
    update qal_oq.runs set status='submitting',approval_id=aid,approved_at=t,plan=d->'plan',plan_sha256=d->>'planSha256',
      credits=amount,charged_month=m,credit_state='reserved' where id=jid;
  elsif p_action='bound' then
    if r.status not in ('submitting','review') or r.provider_job_id is not null or d->>'providerJobId' is null
      then raise exception 'INVALID_STATE'; end if;
    update qal_oq.runs set status='active',credit_state='reserved',error=null,
      provider_job_id=d->>'providerJobId',provider_status=d->>'providerStatus' where id=jid;
  elsif p_action='refused' then
    if r.status<>'submitting' then raise exception 'INVALID_STATE'; end if;
    perform qal_oq.release_shots(r);
    update qal_oq.runs set status='failed',credit_state='released',error=coalesce(d->>'error','PROVIDER_REFUSED') where id=jid;
  elsif p_action='uncertain' then
    if r.status<>'submitting' then raise exception 'INVALID_STATE'; end if;
    update qal_oq.runs set status='review',credit_state='held',error='SUBMISSION_UNCERTAIN' where id=jid;
  elsif p_action='absent' then
    -- The provider's complete job list lacks this run's unique name. The row
    -- is final: another attempt needs a new quote and a new approval.
    if r.status<>'review' or r.provider_job_id is not null then raise exception 'INVALID_STATE'; end if;
    if r.approved_at>t-interval '15 minutes' then raise exception 'TOO_EARLY'; end if;
    perform qal_oq.release_shots(r);
    update qal_oq.runs set status='failed',credit_state='released',error='NOT_FOUND_AT_PROVIDER' where id=jid;
  elsif p_action='cancelling' then
    if r.status not in ('active','cancelling') then raise exception 'INVALID_STATE'; end if;
    update qal_oq.runs set status='cancelling',cancel_requested=true where id=jid;
  elsif p_action='progress' then
    outcome:=d->>'outcome';
    if r.status not in ('active','cancelling') then
      -- Two refreshes can both see the end of a run. Keep the first record.
      if r.status is distinct from outcome then raise exception 'INVALID_STATE'; end if;
    elsif outcome='active' then
      update qal_oq.runs set provider_status=d->>'providerStatus' where id=jid;
    elsif outcome='completed' then
      if d->'result'->>'providerJobId' is distinct from r.provider_job_id
         or d->'result'->'hardware' is distinct from to_jsonb(r.hardware) then raise exception 'INVALID_RESULT'; end if;
      update qal_oq.runs set status='completed',provider_status=d->>'providerStatus',result=d->'result',
        credits_used=(d->>'creditsUsed')::numeric,credit_state='settled',
        error=case when (d->>'creditsUsed')::numeric>r.credits then 'COST_MISMATCH' end where id=jid;
    elsif outcome in ('failed','cancelled') then
      update qal_oq.runs set status=outcome,provider_status=d->>'providerStatus',credit_state='released',
        error=case when outcome='failed' then 'PROVIDER_FAILED' end where id=jid;
    else raise exception 'INVALID_REQUEST';
    end if;
  else
    raise exception 'INVALID_REQUEST';
  end if;

  if p_action='list' then
    select coalesce(jsonb_agg(qal_oq.display(s.x) order by (s.x).created_at desc,(s.x).id),'[]'::jsonb) into history
      from (select x from qal_oq.runs x where x.user_id=u and x.org_id=o and x.workspace_id=w
            order by x.created_at desc,x.id limit 10) s;
    return jsonb_build_object('runs',history);
  end if;
  select * into strict r from qal_oq.runs where id=jid;
  return jsonb_build_object('run',qal_oq.display(r),'created',fresh);
exception
  when unique_violation then raise exception 'IDEMPOTENCY_CONFLICT';
  when data_exception or check_violation or not_null_violation then raise exception 'INVALID_REQUEST';
end $$;
revoke all on all functions in schema qal_oq from public, qal_app, qal_import, qal_worker, qal_bq_worker;

create function qal.open_quantum_runs(action text, data jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if action is null or qal.actor() is null or data->>'userId' is distinct from qal.actor()::text
      or not qal.horus_eligible() or not qal.allowed((data->>'orgId')::uuid,true) then
    raise exception 'FORBIDDEN';
  end if;
  return qal_oq.dispatch(action, data);
end $$;
revoke all on function qal.open_quantum_runs(text,jsonb) from public, qal_app, qal_import, qal_worker, qal_bq_worker;
grant execute on function qal.open_quantum_runs(text,jsonb) to qal_app;
commit;
