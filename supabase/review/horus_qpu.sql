-- Review only. Reconcile the target schema and qualify on a disposable database first.
-- Requires the personal credential schema in bluequbit_personal.sql. No automatic
-- installation, new keys, billing permissions, network calls or default budgets.
-- Keep qal_horus out of exposed schemas. Service-only callers must verify SSO,
-- Tier 3 HMAC claims, signed capsule, backend capability and the complete RFC 8785
-- plan hash before reserve and before each mark. No key or bearer token belongs here.
begin;
set local lock_timeout = '5s';

create schema qal_horus;
revoke all on schema qal_horus from public, anon, authenticated;
grant usage on schema qal_horus to service_role;

-- Only a reviewed administrator operation may provision or raise these limits.
-- Each workspace gets one pinned, independently identified target per UTC month.
create table qal_horus.budgets (
  org_id uuid not null,
  workspace_id uuid not null,
  period_month date not null check (extract(day from period_month)=1),
  backend_id text not null check (
    backend_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$'
    and lower(backend_id) not in ('quantum','cpu','gpu','mps','sim','simulator','mock','test',
                                  'mps.cpu','mps.gpu','pps','pps.cpu','pps.gpu','pauli-path','pauli-path.gpu')),
  workspace_cents bigint not null check (workspace_cents>0),
  workspace_shots bigint not null check (workspace_shots>0),
  user_cents bigint not null check (user_cents between 1 and workspace_cents),
  user_shots bigint not null check (user_shots between 1 and workspace_shots),
  primary key(org_id,workspace_id,period_month)
);

-- approval_id is the single-use jti and campaign identifier. Keep its original
-- billing month and version even if the credential is rotated or disconnected.
create table qal_horus.campaigns (
  approval_id uuid primary key,
  panel text not null check (panel in ('spreading','torus','both')),
  org_id uuid not null,
  workspace_id uuid not null,
  user_id uuid not null,
  credential_version uuid not null,
  period_month date not null,
  plan_sha256 text not null unique check (plan_sha256 ~ '^[a-f0-9]{64}$'
    and plan_sha256<>'56d966b9299c39d9f2b8cee790f592b783480432898c694bc1ea39b84d09e2a3'),
  quote_sha256 text not null check (quote_sha256 ~ '^[a-f0-9]{64}$'),
  backend_id text not null,
  approval_expires_at timestamptz not null,
  quote_expires_at timestamptz not null,
  max_cents bigint not null check (max_cents>0),
  shots integer not null check (shots between 4096 and 131072),
  trials integer not null check (trials>=5),
  foreign key(org_id,workspace_id,period_month) references qal_horus.budgets
);
create index campaigns_usage on qal_horus.campaigns(org_id,workspace_id,period_month,user_id);

create table qal_horus.jobs (
  job_id uuid primary key,
  approval_id uuid not null references qal_horus.campaigns,
  case_id text not null check (case_id in (
    'op_t0','op_free_t1','op_free_t2','op_free_t4','op_free_t6','op_free_echo',
    'op_tilt_t1','op_tilt_t2','op_tilt_t4','op_tilt_t6','op_tilt_echo',
    'tor_line_even_x','tor_line_even_y','tor_line_odd_x','tor_line_odd_y',
    'tor_bent_even_x','tor_bent_even_y','tor_bent_odd_x','tor_bent_odd_y',
    'tor_pi_even','tor_pi_odd','tor_fault_y')),
  trial integer not null check (trial>=1),
  quoted_cents integer not null check (quoted_cents between 1 and 99999999),
  state text not null default 'reserved' check (state in ('reserved','marked','bound','held','settled','cancelled')),
  marked_at timestamptz,
  submitted_sha256 text check (submitted_sha256 ~ '^[a-f0-9]{64}$'),
  provider_job_id text unique check (provider_job_id ~ '^[A-Za-z0-9._:-]{1,160}$'),
  actual_cents bigint check (actual_cents>=0),
  observation_sha256 text check (observation_sha256 ~ '^[a-f0-9]{64}$'),
  reason text check (reason ~ '^[A-Z_]{1,48}$'),
  unique(approval_id,case_id,trial),
  check ((state in ('reserved','cancelled'))=(marked_at is null)),
  check ((marked_at is null)=(submitted_sha256 is null)),
  check (state not in ('bound','settled') or provider_job_id is not null),
  check ((state='held')=(reason is not null)),
  check (state<>'settled' or (actual_cents is not null and actual_cents<=quoted_cents and observation_sha256 is not null))
);
alter table qal_horus.budgets enable row level security;
alter table qal_horus.campaigns enable row level security;
alter table qal_horus.jobs enable row level security;
revoke all on all tables in schema qal_horus from public, anon, authenticated, service_role;
grant select on all tables in schema qal_horus to service_role;
grant insert on qal_horus.campaigns, qal_horus.jobs to service_role;
grant update(state,marked_at,submitted_sha256,provider_job_id,actual_cents,observation_sha256,reason)
  on qal_horus.jobs to service_role;

-- Service RPC contract, camelCase JSON. Times are UTC ISO 8601, ids are UUIDs
-- except providerJobId and backendId. Hashes are lowercase SHA-256. Every price
-- is an integer in USD cents. The server checks these exact values against the
-- signed approval, revalidates entitlement, and refuses unverified physical targets.
-- Common fields: orgId workspaceId userId credentialVersion approvalId
-- planSha256 backendId shots trials quoteExpiresAt.
-- reserve additionally requires panel ('spreading', 'torus', 'both'), quoteSha256,
-- approvalExpiresAt, maxCents, jobs: [{jobId, caseId, trial, quotedCents}, ...].
-- The dedicated horus.qpu jti consumes the digest of the complete approved plan.
-- All subsequent calls require the common fields plus one job's four fields:
-- mark + submittedSha256, freshCents. bind + providerJobId. hold + code.
-- bound returns providerJobId and submittedSha256. cancel never initiates a refund
-- after marking. settle + providerJobId, actualCents, observationSha256 (persist the
-- verified observation first). A held response never authorizes further submission.
-- mark must commit successfully before making the provider request. A caller which
-- lost the response cannot reuse the mark. bind may record one delayed ID after
-- hold without reopening the job. No transition automatically retries a paid call.
create function public.qal_horus_qpu(p_action text,p_data jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
 d jsonb:=p_data;
 u uuid; o uuid; w uuid; cv uuid; aid uuid;
 t timestamptz; m date; cap bigint; total_cents bigint; total_shots bigint;
 work_cents bigint; work_shots bigint; member_cents bigint; member_shots bigint;
 amount bigint;
 b qal_horus.budgets;
 c qal_horus.campaigns;
 j qal_horus.jobs;
begin
 if current_user<>'service_role' then raise exception 'FORBIDDEN'; end if;
 if p_action is null or p_action not in ('reserve','mark','bind','bound','settle','cancel','hold')
    or jsonb_typeof(d) is distinct from 'object' or octet_length(d::text)>1048576 then
   raise exception 'INVALID_REQUEST';
 end if;
 u:=(d->>'userId')::uuid; o:=(d->>'orgId')::uuid; w:=(d->>'workspaceId')::uuid;
 cv:=(d->>'credentialVersion')::uuid; aid:=(d->>'approvalId')::uuid;
 -- Same short transaction lock as personal credential rotation and the CPU queue.
 perform pg_advisory_xact_lock(1129337154,1);
 t:=clock_timestamp();
 m:=date_trunc('month',t at time zone 'UTC')::date;

 if p_action in ('reserve','mark','bound') then
   if not qal_bq.allowed(u,o,w,null) or not exists (
      select 1 from public.organization_members where org_id=o and user_id=u
        and role in ('owner','admin','operator')) then raise exception 'FORBIDDEN'; end if;
   if not exists (
      select 1 from qal_bq.credentials where org_id=o and workspace_id=w and user_id=u
        and version=cv and revoked_at is null and verified_at>t-interval '24 hours' and verified_at<=t
   ) then raise exception 'KEY_CHANGED_OR_STALE'; end if;
 end if;
 if p_action in ('reserve','mark') then
   select * into b from qal_horus.budgets where org_id=o and workspace_id=w and period_month=m;
   if not found or b.backend_id is distinct from d->>'backendId' then raise exception 'NO_PAID_BUDGET_OR_TARGET'; end if;
   if exists (select 1 from qal_horus.jobs x join qal_horus.campaigns y using(approval_id)
     where y.org_id=o and y.workspace_id=w and
       (x.state='held' or (x.state='marked' and x.marked_at<=t-interval '120 seconds')))
     then raise exception 'REVIEW_REQUIRED'; end if;
 end if;

 if p_action='reserve' then
   c.panel:=d->>'panel';
   c.shots:=(d->>'shots')::integer; c.trials:=(d->>'trials')::integer;
   c.approval_expires_at:=(d->>'approvalExpiresAt')::timestamptz;
   c.quote_expires_at:=(d->>'quoteExpiresAt')::timestamptz;
   if c.approval_expires_at is null or c.quote_expires_at is null
      or c.approval_expires_at<=t or c.approval_expires_at>t+interval '300 seconds'
      or c.quote_expires_at<=t or not isfinite(c.quote_expires_at) then raise exception 'EXPIRED'; end if;
   if jsonb_typeof(d->'jobs') is distinct from 'array' or c.shots is null or c.shots not between 4096 and 131072
      or c.trials is null or c.trials<5 or c.panel is null or c.panel not in ('spreading','torus','both')
      or jsonb_array_length(d->'jobs')<>(case when c.panel='both' then 22 else 11 end)::bigint*c.trials
      then raise exception 'INVALID_PANEL'; end if;
   -- Duplicate approvals fail the global jti constraint. All inserts roll back
   -- together on quota, quote, job, or manifest failure.
   insert into public.approval_tokens_used(jti,org_id,user_id,command,args_hash,expires_at)
     values(aid,o,u,'horus.qpu',d->>'planSha256',c.approval_expires_at);
   insert into qal_horus.campaigns(approval_id,panel,org_id,workspace_id,user_id,credential_version,
     period_month,plan_sha256,quote_sha256,backend_id,approval_expires_at,quote_expires_at,max_cents,shots,trials)
     values(aid,c.panel,o,w,u,cv,m,d->>'planSha256',d->>'quoteSha256',b.backend_id,
       c.approval_expires_at,c.quote_expires_at,(d->>'maxCents')::bigint,c.shots,c.trials) returning * into c;
   -- The allowlist, (case_id,trial) uniqueness, cardinality and trial range
   -- jointly require every case exactly once in each independent trial.
   insert into qal_horus.jobs(job_id,approval_id,case_id,trial,quoted_cents)
     select (entry->>'jobId')::uuid,aid,entry->>'caseId',(entry->>'trial')::integer,
            (entry->>'quotedCents')::integer from jsonb_array_elements(d->'jobs') entry;
   if exists (select 1 from qal_horus.jobs where approval_id=aid and
      (trial>c.trials or (c.panel='spreading' and left(case_id,3)<>'op_')
       or (c.panel='torus' and left(case_id,4)<>'tor_')))
     then raise exception 'INVALID_PANEL'; end if;
   select sum(quoted_cents),sum(c.shots) into total_cents,total_shots from qal_horus.jobs where approval_id=aid;
   if total_cents>c.max_cents then raise exception 'CAP_EXCEEDED'; end if;
   select monthly_shot_quota into cap from public.organizations where id=o for share;
   insert into public.org_usage_ledger(org_id,period_month) values(o,m) on conflict(org_id,period_month) do nothing;
   update public.org_usage_ledger set shots_used=shots_used+total_shots,
      requests_count=requests_count+jsonb_array_length(d->'jobs'),updated_at=t
     where org_id=o and period_month=m and shots_used+total_shots<=cap;
   if not found then raise exception 'ORG_QUOTA_EXCEEDED'; end if;
 else
   select * into c from qal_horus.campaigns where approval_id=aid and org_id=o and workspace_id=w
       and user_id=u and credential_version=cv and plan_sha256=d->>'planSha256'
       and backend_id=d->>'backendId' and shots=(d->>'shots')::integer and trials=(d->>'trials')::integer
       and quote_expires_at=(d->>'quoteExpiresAt')::timestamptz;
   if not found then raise exception 'CAMPAIGN_MISMATCH'; end if;
   select * into j from qal_horus.jobs where approval_id=aid and job_id=(d->>'jobId')::uuid
       and case_id=d->>'caseId' and trial=(d->>'trial')::integer and quoted_cents=(d->>'quotedCents')::integer for update;
   if not found then raise exception 'JOB_MISMATCH'; end if;
 end if;

 if p_action in ('reserve','mark') then
   -- New jobs are included. Count unsettled reservations and actual settled
   -- costs. Held jobs never automatically release either resource.
   select sum(coalesce(x.actual_cents,x.quoted_cents)),sum(y.shots),
          coalesce(sum(coalesce(x.actual_cents,x.quoted_cents)) filter(where y.user_id=u),0),
          coalesce(sum(y.shots) filter(where y.user_id=u),0)
     into work_cents,work_shots,member_cents,member_shots
     from qal_horus.jobs x join qal_horus.campaigns y using(approval_id)
     where y.org_id=o and y.workspace_id=w and y.period_month=m and x.state<>'cancelled';
   if work_cents>b.workspace_cents or member_cents>b.user_cents or work_shots>b.workspace_shots
      or member_shots>b.user_shots then raise exception 'PAID_QUOTA_EXCEEDED'; end if;
   if c.period_month<>m or least(c.quote_expires_at,c.approval_expires_at)<=clock_timestamp()
     then raise exception 'EXPIRED'; end if;
   if p_action='reserve' then
     return jsonb_build_object('reservedShots',total_shots,'reservedCents',total_cents,'approvalId',aid);
   end if;
   if j.state<>'reserved' or d->>'submittedSha256' is null
      or coalesce((d->>'freshCents')::bigint,-1) not between 1 and j.quoted_cents
     then raise exception 'STALE_OR_ALREADY_MARKED'; end if;
   update qal_horus.jobs set state='marked',marked_at=clock_timestamp(),submitted_sha256=d->>'submittedSha256'
     where job_id=j.job_id;
 elsif p_action='bind' then
   if j.state not in ('marked','held') or j.provider_job_id is not null or d->>'providerJobId' is null
     then raise exception 'INVALID_BINDING'; end if;
   update qal_horus.jobs set provider_job_id=d->>'providerJobId',state=case when j.state='held' then 'held' else 'bound' end
     where job_id=j.job_id;
 elsif p_action='bound' then
   if j.state<>'bound' then raise exception 'NOT_BOUND'; end if;
   return jsonb_build_object('providerJobId',j.provider_job_id,'submittedSha256',j.submitted_sha256);
 elsif p_action='settle' then
   if j.state<>'bound' or j.provider_job_id is distinct from d->>'providerJobId'
     then raise exception 'INVALID_BINDING'; end if;
   amount:=(d->>'actualCents')::bigint;
   if amount is null or amount<0 or amount>j.quoted_cents or d->>'observationSha256' is null then
     update qal_horus.jobs set state='held',reason='UNEXPECTED_RESULT' where job_id=j.job_id;
     return jsonb_build_object('ok',false,'held',true);
   end if;
   update qal_horus.jobs set state='settled',actual_cents=amount,observation_sha256=d->>'observationSha256'
     where job_id=j.job_id;
 elsif p_action='cancel' and j.state='reserved' then
   update public.org_usage_ledger set shots_used=shots_used-c.shots,updated_at=t
     where org_id=o and period_month=c.period_month and shots_used>=c.shots;
   if not found then raise exception 'LEDGER_MISMATCH'; end if;
   update qal_horus.jobs set state='cancelled' where job_id=j.job_id;
 elsif p_action in ('cancel','hold') and j.state in ('marked','bound') then
   update qal_horus.jobs set state='held',
     reason=case when p_action='cancel' then 'CANCEL_UNCONFIRMED' else coalesce(d->>'code','REVIEW_REQUIRED') end
     where job_id=j.job_id;
   return jsonb_build_object('ok',false,'held',true);
 else
   raise exception 'INVALID_STATE';
 end if;
 return jsonb_build_object('ok',true);
end
$$;
revoke all on function public.qal_horus_qpu(text,jsonb) from public, anon, authenticated;
grant execute on function public.qal_horus_qpu(text,jsonb) to service_role;
commit;
