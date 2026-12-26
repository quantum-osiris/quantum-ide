-- Neon-only successor to both private account surfaces. Existing Supabase
-- tables are absent. This does not enable the optional CPU integration.
begin;
set local lock_timeout = '5s';

create table qal.horus_studio_projects (
  owner_id uuid not null default qal.actor(),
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
create index horus_studio_recent on qal.horus_studio_projects (owner_id, updated_at desc, id);
alter table qal.horus_studio_projects enable row level security;
alter table qal.horus_studio_projects force row level security;
revoke all on qal.horus_studio_projects from public, qal_app, qal_import, qal_worker;
grant select, delete on qal.horus_studio_projects to qal_app;
grant insert (id, project), update (project) on qal.horus_studio_projects to qal_app;

-- Capture snapshots belong to an individual, independent of the open project.
-- Recheck access inside the mutation statement, including membership revocation.
create function qal.studio_allowed(writing boolean) returns boolean
language sql stable security invoker set search_path=pg_catalog as $$
  select qal.horus_eligible() and exists (
    select from qal.horus_memberships h
    join qal.organization_members m using (org_id,user_id)
    join qal.workspaces w on w.id=h.workspace_id and w.org_id=h.org_id
    join qal.organizations o on o.id=h.org_id
    where h.user_id=qal.actor() and qal.allowed(h.org_id,writing) and not o.sso_enforced
      and (not writing or (h.role <> 'viewer' and m.role <> 'viewer'))
  )
$$;
revoke all on function qal.studio_allowed(boolean) from public;
grant execute on function qal.studio_allowed(boolean) to qal_app;
create policy studio_read on qal.horus_studio_projects for select to qal_app
  using (owner_id=qal.actor() and qal.studio_allowed(false));
create policy studio_write on qal.horus_studio_projects for all to qal_app
  using (owner_id=qal.actor() and qal.studio_allowed(true))
  with check (owner_id=qal.actor() and qal.studio_allowed(true));

create function qal.horus_studio_revision() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.revision := old.revision + 1;
  new.updated_at := clock_timestamp();
  return new;
end;
$$;
revoke all on function qal.horus_studio_revision() from public;
create trigger horus_studio_revision before update on qal.horus_studio_projects
  for each row execute function qal.horus_studio_revision();

-- The CLI worker must not gain access to personal credentials. Provision no
-- login here. The disabled-by-default CPU worker needs its own restricted login.
create role qal_bq_worker nologin nosuperuser nobypassrls;
grant usage on schema qal to qal_bq_worker;
create schema qal_bq;
revoke all on schema qal_bq from public, qal_import, qal_app, qal_worker, qal_bq_worker;

create table qal_bq.credentials (
  org_id uuid not null,
  workspace_id uuid not null,
  user_id uuid not null,
  version uuid not null unique,
  label text not null check (length(label) between 1 and 80),
  fingerprint text check (fingerprint ~ '^[a-f0-9]{12}$'),
  encrypted text check (encrypted ~ '^v1:[0-9a-f]{24}:[0-9a-f]{32}:([0-9a-f]{2})+$'),
  verified_at timestamptz,
  revoked_at timestamptz,
  primary key (org_id, workspace_id, user_id),
  foreign key (org_id,user_id) references qal.organization_members(org_id,user_id) on delete cascade,
  foreign key (workspace_id) references qal.workspaces(id) on delete cascade,
  check ((revoked_at is null and encrypted is not null and fingerprint is not null)
    or (revoked_at is not null and encrypted is null and fingerprint is null and verified_at is null))
);
create table qal_bq.heartbeat (
  singleton boolean primary key default true check (singleton),
  last_seen timestamptz not null
);
create table qal_bq.jobs (
  id uuid primary key,
  kind text not null check (kind in ('test','run')),
  user_id uuid not null,
  org_id uuid not null,
  workspace_id uuid not null,
  project_id uuid,
  credential_version uuid not null,
  status text not null check (status in ('checking','verified','estimating','ready','queued',
     'submitting','running','cancelling','cancelled','completed','failed','review','expired')),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  approval_id uuid unique,
  approved_at timestamptz,
  charged_month date,
  shots integer check (shots between 1 and 4096),
  frozen jsonb,
  estimated_cost_usd numeric check (estimated_cost_usd = 0),
  actual_cost_usd numeric,
  budget_state text not null default 'none' check (budget_state in ('none','reserved','settled','held','released')),
  provider_job_id text unique check (provider_job_id ~ '^[A-Za-z0-9._:-]{1,160}$'),
  submitted_sha256 text check (submitted_sha256 ~ '^[a-f0-9]{64}$'),
  result jsonb,
  error text check (error ~ '^[A-Z_]{1,48}$'),
  cancel_requested boolean not null default false,
  cancel_sent boolean not null default false,
  next_at timestamptz not null default clock_timestamp(),
  retries integer not null default 0,
  lease_id uuid,
  lease_op text check (lease_op in ('test','estimate','submit','poll','cancel')),
  lease_until timestamptz,
  check ((lease_id is null) = (lease_op is null) and (lease_id is null) = (lease_until is null)),
  check ((kind='run' and shots is not null and frozen is not null)
      or (kind='test' and shots is null and frozen is null and project_id is null)),
  check ((approval_id is null) = (approved_at is null)),
  check ((charged_month is null) = (budget_state in ('none','released'))),
  check (status <> 'completed' or (result is not null and actual_cost_usd is not null
      and actual_cost_usd=0 and budget_state='settled' and provider_job_id is not null))
);
create index jobs_history on qal_bq.jobs (org_id,workspace_id,user_id,created_at desc);
create index jobs_usage on qal_bq.jobs (org_id,workspace_id,charged_month,user_id) where charged_month is not null;
create index jobs_pending on qal_bq.jobs (next_at,created_at)
    where status in ('checking','estimating','queued','submitting','running','cancelling');

-- Only the locked-search-path definer entry points may access these tables.
do $$
declare t regclass;
begin
  foreach t in array array['qal_bq.credentials','qal_bq.jobs','qal_bq.heartbeat']::regclass[] loop
    execute format('alter table %s enable row level security', t);
    execute format('alter table %s force row level security', t);
    execute format('create policy dispatch on %s to current_user using (true) with check (true)', t);
  end loop;
end $$;
revoke all on all tables in schema qal_bq from public, qal_import, qal_app, qal_worker, qal_bq_worker;

-- A lease must also be denied if the account was disabled between requests.
-- Historical project authors are resolved only through the verified mapping.
create function qal_bq.allowed(u uuid, o uuid, w uuid, p uuid) returns boolean
language sql stable security invoker set search_path = '' as $$
 select exists (
   select 1 from qal.organization_members m
   join qal.organizations org on org.id=m.org_id and org.sso_enforced is false
   join qal.workspaces x on x.org_id=m.org_id
   join qal.horus_memberships h on (h.user_id,h.org_id,h.workspace_id)=(m.user_id,m.org_id,x.id)
   join neon_auth."user" a on a.id=m.user_id
   left join qal_transition.subjects s on s.neon_id=a.id
   where m.user_id=u and m.org_id=o and x.id=w
     and a."emailVerified" is true and not coalesce(a.banned,false)
     and (s.neon_id is null or (s.revoked_at is null and
          s.email_digest=encode(sha256(convert_to(lower(a.email),'UTF8')),'hex')))
     and m.role in ('owner','admin','operator','member') and h.role <> 'viewer'
     and (p is null or exists (
       select 1 from qal.projects y where y.id=p and y.created_by in (u,s.original_id)
          and y.org_id=o and y.workspace_id=w and not y.archived))
 )
$$;

create function qal_bq.display(j qal_bq.jobs) returns jsonb
language sql stable security invoker set search_path = '' as $$
 select jsonb_build_object(
   'id',j.id,'kind',j.kind,'status',
    case when j.status in ('checking','estimating','ready','queued') and j.expires_at<=now()
         then 'expired' else j.status end,
   'credentialVersion',j.credential_version,'createdAt',j.created_at,'error',j.error,
   'tag',j.id,'expiresAt',j.expires_at)
 || case when j.kind='run' then jsonb_build_object(
   'projectId',j.project_id,'shots',j.shots,'sourceSha256',j.frozen->>'sourceSha256',
   'qubits',j.frozen->'ir'->'qubits','estimatedCostUsd',j.estimated_cost_usd,
   'providerJobId',j.provider_job_id,'result',j.result,'approvalId',j.approval_id)
   else '{}'::jsonb end
$$;

-- Return a shot reservation once, and only while no external submission could have begun.
-- Marked work remains charged, including a lost provider acknowledgement.
create function qal_bq.stop_job(which uuid, final_state text, reason text) returns void
language plpgsql security invoker set search_path = '' as $$
declare
 j qal_bq.jobs;
 release_shots boolean;
begin
 select * into strict j from qal_bq.jobs where id=which for update;
 release_shots := j.budget_state='reserved' and j.submitted_sha256 is null;
 if release_shots then
   update qal.org_usage_ledger set shots_used=shots_used-j.shots, updated_at=clock_timestamp()
    where org_id=j.org_id and period_month=j.charged_month and shots_used>=j.shots;
   if not found then
     -- Never invent a refund or abort another tenant's lease when a ledger
     -- is missing or inconsistent. Preserve the original month for review.
     update qal_bq.jobs set status='review',budget_state='held',error='LEDGER_MISMATCH',
       lease_id=null,lease_op=null,lease_until=null where id=which;
     return;
   end if;
 end if;
 update qal_bq.jobs set status=final_state,error=reason,lease_id=null,lease_op=null,lease_until=null,
   charged_month=case when release_shots then null else charged_month end,
   budget_state=case when release_shots then 'released' when budget_state='reserved' then 'held' else budget_state end
 where id=which;
end
$$;

-- This is a single permission boundary for server-to-server callers. No network
-- operation occurs inside a transaction. The short writer lock serializes key rotation,
-- leases and cancellation. The existing usage row also serializes unrelated quota writers.
create function qal_bq.dispatch(p_action text, p_data jsonb) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
 d jsonb := p_data;
 u uuid; o uuid; w uuid; p uuid; jid uuid; cv uuid; aid uuid;
 t timestamptz;
 online boolean;
 c qal_bq.credentials;
 j qal_bq.jobs;
 item qal_bq.jobs;
 op text;
 task jsonb;
 result_set jsonb;
 outcome text;
 reason text;
 ready_to_use boolean;
 frozen jsonb;
 old_version uuid;
 n integer;
 m date;
 quota bigint;
 work_shots bigint;
 user_shots bigint;
 res jsonb;
 actual numeric;
 width integer;
 total numeric;
begin
 if p_action is null or jsonb_typeof(d) is distinct from 'object' or octet_length(d::text)>1500000 then
   raise exception 'INVALID_REQUEST';
 end if;
 if p_action not in ('status','receipt') then
   perform pg_advisory_xact_lock(1129337154, 1);
 end if;
 t := clock_timestamp();
 online := exists(select 1 from qal_bq.heartbeat where last_seen>t-interval '90 seconds');
 jid := (d->>'jobId')::uuid;

 if p_action='claim' then
   insert into qal_bq.heartbeat(last_seen) values(t)
   on conflict(singleton) do update set last_seen=excluded.last_seen;
   -- Refresh only expired work. A submission marker is never eligible for re-dispatch.
   for item in select * from qal_bq.jobs where
       (status in ('checking','estimating','queued','ready') and expires_at<=t)
       or (status='queued' and charged_month<>date_trunc('month',t at time zone 'UTC')::date)
       or (status='submitting' and lease_until<=t)
       or (lease_op='cancel' and lease_until<=t)
       or (status in ('running','cancelling') and approved_at<t-interval '24 hours')
     order by created_at limit 32 for update skip locked
   loop
     if item.lease_op='cancel' then
       perform qal_bq.stop_job(item.id,'review','CANCEL_UNCONFIRMED');
     elsif item.submitted_sha256 is not null then
       perform qal_bq.stop_job(item.id,'review','RECONCILE_PROVIDER');
     else
       perform qal_bq.stop_job(item.id,'expired','PREVIEW_EXPIRED');
     end if;
   end loop;

   select * into j from qal_bq.jobs
   where status in ('checking','estimating','queued','running','cancelling')
     -- A timed-out cancel is ambiguous, including when the sweep limit was hit.
     and lease_op is distinct from 'cancel'
     and (lease_id is null or lease_until<=t) and next_at<=t
     and ((status in ('checking','estimating','queued') and expires_at>t)
       or (status in ('running','cancelling') and approved_at>=t-interval '24 hours'))
   order by next_at,created_at,id limit 1 for update skip locked;
   if not found then return jsonb_build_object('task',null); end if;
   select * into c from qal_bq.credentials where user_id=j.user_id and org_id=j.org_id
     and workspace_id=j.workspace_id and version=j.credential_version and revoked_at is null;
   if not found or not qal_bq.allowed(j.user_id,j.org_id,j.workspace_id,j.project_id)
      or (j.status in ('queued','estimating') and (c.verified_at is null or c.verified_at<=t-interval '24 hours')) then
     perform qal_bq.stop_job(j.id,case when j.submitted_sha256 is null then 'failed' else 'review' end,'ACCESS_CHANGED');
     return jsonb_build_object('task',null);
   end if;
   op := case j.status when 'checking' then 'test' when 'estimating' then 'estimate'
           when 'queued' then 'submit' when 'cancelling' then
            case when j.cancel_sent then 'poll' else 'cancel' end else 'poll' end;
   update qal_bq.jobs set lease_id=gen_random_uuid(),lease_op=op,lease_until=t+interval '120 seconds'
     where id=j.id returning * into j;
   task := jsonb_build_object('jobId',j.id,'tag',j.id,'leaseId',j.lease_id,'op',op);
   if op in ('submit','estimate') then
     task := task || jsonb_build_object('shots',j.shots,'ir',j.frozen->'ir');
   elsif op in ('poll','cancel') then
     task := task || jsonb_build_object('shots',j.shots,'ir',j.frozen->'ir','providerJobId',j.provider_job_id,'submittedSha256',j.submitted_sha256);
   end if;
   return jsonb_build_object('task',task);
 end if;

 if p_action in ('credential','mark','finish') then
   select * into j from qal_bq.jobs where id=jid and lease_id=(d->>'leaseId')::uuid and lease_until>t for update;
   if not found then raise exception 'LEASE_INVALID'; end if;
   select * into c from qal_bq.credentials where org_id=j.org_id and workspace_id=j.workspace_id
       and user_id=j.user_id and version=j.credential_version and revoked_at is null;
   ready_to_use := found and qal_bq.allowed(j.user_id,j.org_id,j.workspace_id,j.project_id);
   if p_action in ('credential','mark') then
     if not ready_to_use then raise exception 'KEY_CHANGED'; end if;
     if j.status in ('checking','estimating','queued') and j.expires_at<=t then raise exception 'PREVIEW_EXPIRED'; end if;
     if j.status in ('estimating','queued') and (c.verified_at is null or c.verified_at<=t-interval '24 hours') then
       raise exception 'KEY_UNVERIFIED';
     end if;
     if p_action='credential' then
       if j.status='submitting' then raise exception 'INVALID_STATE'; end if;
       return jsonb_build_object('encrypted',c.encrypted,'version',c.version,'userId',c.user_id,'workspaceId',c.workspace_id,'orgId',c.org_id);
     end if;
     if j.lease_op<>'submit' or j.status<>'queued' or j.approval_id is null or j.budget_state<>'reserved'
         or j.estimated_cost_usd is distinct from 0 or j.cancel_requested
         or coalesce(d->>'submittedSha256','') !~ '^[0-9a-f]{64}$' then raise exception 'INVALID_STATE'; end if;
     if j.charged_month is distinct from date_trunc('month',t at time zone 'UTC')::date then
       raise exception 'PREVIEW_EXPIRED';
     end if;
     if exists(select 1 from qal_bq.jobs where workspace_id=j.workspace_id and org_id=j.org_id
        and status='review' and budget_state='held') then raise exception 'REVIEW_REQUIRED'; end if;
     update qal_bq.jobs set status='submitting',submitted_sha256=d->>'submittedSha256',
       lease_until=t+interval '120 seconds' where id=jid;
     return jsonb_build_object('ok',true);
   end if;

   outcome:=d->>'outcome';
   reason:=d->>'error';
   if reason is not null and reason !~ '^[A-Z_]{1,48}$' then raise exception 'INVALID_REQUEST'; end if;
   if reason='INVALID_CREDENTIAL' or (j.lease_op='test' and outcome in ('failed','review')) then
     update qal_bq.credentials set verified_at=null where version=j.credential_version;
   end if;
   -- Record the acknowledged ID even if revocation raced an in-flight request.
   if j.status='submitting' and j.lease_op='submit' then
     if outcome='submitted' and coalesce(d->>'providerJobId','') ~ '^[A-Za-z0-9._:-]{1,160}$'
        and not exists(select 1 from qal_bq.jobs where provider_job_id=d->>'providerJobId') then
       update qal_bq.jobs set provider_job_id=d->>'providerJobId', status=case
         when not ready_to_use then 'review' when cancel_requested then 'cancelling' else 'running' end,
         error=case when not ready_to_use then 'ACCESS_CHANGED' end,
         budget_state=case when not ready_to_use then 'held' else budget_state end,
         retries=0, next_at=t+interval '2 seconds',lease_id=null,lease_op=null,lease_until=null where id=jid;
     else
       perform qal_bq.stop_job(jid,'review',coalesce(reason,'SUBMISSION_UNCERTAIN'));
     end if;
     return jsonb_build_object('ok',true);
   end if;
   if not ready_to_use then raise exception 'KEY_CHANGED'; end if;
   if j.lease_op='cancel' and outcome='retry' then
     -- An uncertain mutation must not be repeated or presented as acknowledged.
     perform qal_bq.stop_job(jid,'review','CANCEL_UNCONFIRMED');
   elsif outcome='retry' and j.retries<3 then
     update qal_bq.jobs set lease_id=null,lease_op=null,lease_until=null,retries=retries+1,
        next_at=t+make_interval(secs=>least(60,5*(1<<j.retries))) where id=jid;
     return jsonb_build_object('ok',true);
   elsif outcome in ('failed','review','retry') then
     perform qal_bq.stop_job(jid,case when j.submitted_sha256 is not null or outcome='review' then 'review' else 'failed' end,
        coalesce(reason,'PROVIDER_FAILED'));
   elsif j.lease_op='test' and outcome='verified' then
     if j.expires_at<=t then raise exception 'PREVIEW_EXPIRED'; end if;
     update qal_bq.credentials set verified_at=t where version=j.credential_version;
     update qal_bq.jobs set status='verified' where id=jid;
   elsif j.lease_op='estimate' and outcome='estimated' then
     if j.expires_at<=t then raise exception 'PREVIEW_EXPIRED'; end if;
     if d->'estimatedCostUsd' is distinct from '0'::jsonb then
       perform qal_bq.stop_job(jid,'failed','BUDGET_EXCEEDED');
     else
       update qal_bq.jobs set status='ready',estimated_cost_usd=0 where id=jid;
     end if;
   elsif j.lease_op in ('poll','cancel') and outcome='running' then
     -- The worker acknowledged the cancellation request. Poll for the actual
     -- terminal state, which could still be a successful completion.
     update qal_bq.jobs set cancel_sent=cancel_sent or j.lease_op='cancel',
       retries=0,next_at=t+interval '10 seconds' where id=jid;
   elsif j.lease_op in ('poll','cancel') and outcome='cancelled' then
     perform qal_bq.stop_job(jid,'cancelled','COST_UNCONFIRMED');
   elsif j.lease_op in ('poll','cancel') and outcome='completed' then
     res:=d->'result';
     if jsonb_typeof(res) is distinct from 'object'
        or res->>'providerJobId' is distinct from j.provider_job_id
        or res->>'submittedSha256' is distinct from j.submitted_sha256
        or res->>'tag' is distinct from jid::text or res->>'device' is distinct from 'cpu'
        or res->'shots' is distinct from to_jsonb(j.shots)
        or jsonb_typeof(res->'counts') is distinct from 'object'
        or coalesce(jsonb_typeof(res->'runtimeSeconds'),'') not in ('number','null')
        or coalesce((res->>'runtimeSeconds')::numeric,0)<0 then
       raise exception 'INVALID_RESULT';
     end if;
     width:=(j.frozen->'ir'->>'qubits')::integer;
     if exists(select 1 from jsonb_each(res->'counts') as pair where
       length(pair.key)<>width or pair.key !~ '^[01]+$' or jsonb_typeof(pair.value)<>'number'
       or pair.value::text !~ '^(0|[1-9][0-9]{0,3})$') then raise exception 'INVALID_RESULT'; end if;
     select sum(value::text::numeric) into total from jsonb_each(res->'counts');
     if total is distinct from j.shots::numeric then raise exception 'INVALID_RESULT'; end if;
     actual:=case when jsonb_typeof(res->'costUsd')='number' then (res->>'costUsd')::numeric end;
     if actual is distinct from 0 then
       update qal_bq.jobs set actual_cost_usd=actual where id=jid;
       perform qal_bq.stop_job(jid,'review','COST_UNCONFIRMED');
     else
       update qal_bq.jobs set status='completed',actual_cost_usd=0,budget_state='settled',
         result=jsonb_build_object('providerJobId',j.provider_job_id,'device','cpu','shots',j.shots,
           'counts',res->'counts','runtimeSeconds',res->'runtimeSeconds','costUsd',0,'tag',jid,
           'submittedSha256',j.submitted_sha256)
       where id=jid;
     end if;
   else
     raise exception 'INVALID_STATE';
   end if;
   update qal_bq.jobs set lease_id=null,lease_op=null,lease_until=null where id=jid;
   return jsonb_build_object('ok',true);
 end if;

 if p_action not in ('status','save','disconnect','test','preview','approve','cancel','receipt') then
   raise exception 'INVALID_REQUEST';
 end if;
 u:=(d->>'userId')::uuid; o:=(d->>'orgId')::uuid; w:=(d->>'workspaceId')::uuid;
 cv:=(d->>'credentialVersion')::uuid;
 if not qal_bq.allowed(u,o,w,null) then raise exception 'FORBIDDEN'; end if;
 select * into c from qal_bq.credentials where user_id=u and org_id=o and workspace_id=w and revoked_at is null;

 if p_action in ('save','disconnect') then
   if p_action='save' then
     old_version:=(d->>'expectedVersion')::uuid;
     if not (d ? 'expectedVersion') or c.version is distinct from old_version then raise exception 'KEY_CHANGED'; end if;
     cv:=(d->>'version')::uuid;
     if cv is null or c.version=cv or coalesce(length(d->>'label'),0) not between 1 and 80
       or coalesce(length(d->>'encrypted'),0) not between 16 and 32768
       or coalesce(d->>'fingerprint','') !~ '^[a-f0-9]{12}$' then raise exception 'INVALID_REQUEST'; end if;
   elsif c.version is null or c.version is distinct from cv then
     raise exception 'KEY_CHANGED';
   end if;

   -- Prevent new claims for the old version. A marked operation can still acknowledge
   -- its ID, then moves to review without lending the worker the rotated key.
   for item in select * from qal_bq.jobs where credential_version=c.version and user_id=u and org_id=o and workspace_id=w
        and status in ('checking','estimating','ready','queued','running','cancelling') for update loop
     perform qal_bq.stop_job(item.id,case when item.submitted_sha256 is null then 'cancelled' else 'review' end,'KEY_CHANGED');
   end loop;
   if p_action='save' then
     insert into qal_bq.credentials(org_id,workspace_id,user_id,version,label,fingerprint,encrypted)
        values(o,w,u,cv,d->>'label',d->>'fingerprint',d->>'encrypted')
     on conflict (org_id,workspace_id,user_id) do update set
        version=excluded.version, label=excluded.label, fingerprint=excluded.fingerprint, encrypted=excluded.encrypted,
        revoked_at=null, verified_at=null;
   else
     update qal_bq.credentials set encrypted = null, fingerprint=null,label='Revoked',verified_at=null,revoked_at=t
       where org_id=o and workspace_id=w and user_id=u and version=cv;
   end if;

 elsif p_action in ('test','preview') then
   if jid is null then raise exception 'INVALID_REQUEST'; end if;
   if c.version is null or c.version is distinct from cv then raise exception 'KEY_CHANGED'; end if;
   if p_action='preview' then
     p:=(d->>'projectId')::uuid;
     if not qal_bq.allowed(u,o,w,p) then raise exception 'FORBIDDEN'; end if;
     n:=(d->>'shots')::integer;
     frozen:=d->'frozen';
     if n is null or n not between 1 and 4096 or d->>'tag' is distinct from jid::text
       or jsonb_typeof(frozen) is distinct from 'object'
       or coalesce(frozen->>'sourceSha256','') !~ '^[a-f0-9]{64}$'
       or coalesce(frozen->>'qasmSha256','') !~ '^[a-f0-9]{64}$'
       or coalesce(frozen->>'irSha256','') !~ '^[a-f0-9]{64}$'
       or frozen->>'sourceSha256' is distinct from d->>'sourceSha256'
       or coalesce(octet_length(frozen->>'source'),0) not between 1 and 65536
       or coalesce(octet_length(frozen->>'qasm'),0) not between 1 and 262144
       or encode(sha256(convert_to(frozen->>'source','UTF8')),'hex') is distinct from frozen->>'sourceSha256'
       or encode(sha256(convert_to(frozen->>'qasm','UTF8')),'hex') is distinct from frozen->>'qasmSha256'
       or jsonb_typeof(frozen->'ir') is distinct from 'object'
       or coalesce(frozen->'ir'->>'qubits','') !~ '^([1-9]|1[0-2])$'
       or jsonb_typeof(frozen->'ir'->'ops') is distinct from 'array'
       or jsonb_array_length(frozen->'ir'->'ops') not between 1 and 2000
       or frozen->'ir'->'measurements' is distinct from (
          select jsonb_agg(q order by q) from generate_series(0, least(12,(frozen->'ir'->>'qubits')::integer)-1) q)
       or (frozen - array['source','sourceSha256','qasm','qasmSha256','ir','irSha256']) <> '{}'::jsonb
       or ((frozen->'ir') - array['qubits','ops','measurements']) <> '{}'::jsonb then
       raise exception 'INVALID_REQUEST';
     end if;
   end if;
   select * into j from qal_bq.jobs where id=jid;
   if found then
     if j.user_id<>u or j.org_id<>o or j.workspace_id<>w or j.credential_version<>cv
       or j.kind<>(case when p_action='preview' then 'run' else 'test' end)
       or j.shots is distinct from n or j.project_id is distinct from p or j.frozen is distinct from frozen then
       raise exception 'IDEMPOTENCY_CONFLICT';
     end if;
   else
     if not online then raise exception 'WORKER_OFFLINE'; end if;
     if p_action='preview' and (c.verified_at is null or c.verified_at<=t-interval '24 hours') then
       raise exception 'KEY_UNVERIFIED';
     end if;
     if (select count(*) from qal_bq.jobs where user_id=u and org_id=o and workspace_id=w
          and status in ('checking','estimating','ready','queued') and expires_at>t)>=8 then
       raise exception 'QUOTA_EXCEEDED';
     end if;
     insert into qal_bq.jobs(id,kind,user_id,org_id,workspace_id,project_id,credential_version,
          status,expires_at,shots,frozen)
       values(jid,case when p_action='test' then 'test' else 'run' end,u,o,w,p,cv,
          case when p_action='test' then 'checking' else 'estimating' end,t+interval '10 minutes',n,frozen);
   end if;

 elsif p_action in ('approve','cancel','receipt') then
   select * into j from qal_bq.jobs where id=jid and org_id=o and user_id=u and workspace_id=w;
   if not found or not qal_bq.allowed(u,o,w,j.project_id) then raise exception 'JOB_NOT_FOUND'; end if;
   if p_action='receipt' then
     if j.status<>'completed' or j.result is null then raise exception 'INVALID_STATE'; end if;
     return jsonb_build_object('job',qal_bq.display(j)||jsonb_build_object('frozen',j.frozen));
   elsif p_action='cancel' then
     if j.status in ('checking','estimating','ready','queued') then
       perform qal_bq.stop_job(jid,'cancelled',null);
     elsif j.status='submitting' then
       update qal_bq.jobs set cancel_requested=true where id=jid;
     elsif j.status='running' then
       update qal_bq.jobs set status='cancelling',cancel_requested=true,next_at=t where id=jid;
     elsif j.status not in ('cancelled','cancelling') then
       raise exception 'INVALID_STATE';
     end if;
   else
     aid:=(d->>'approvalId')::uuid;
     if aid is null or j.kind<>'run' then raise exception 'INVALID_REQUEST'; end if;
     if cv is distinct from j.credential_version or c.version is distinct from cv then raise exception 'KEY_CHANGED'; end if;
     if j.shots is distinct from (d->>'shots')::integer or j.frozen->>'sourceSha256' is distinct from d->>'sourceSha256' then
       raise exception 'STALE_INPUT';
     end if;
     if j.approval_id is not null then
       if j.approval_id<>aid then raise exception 'IDEMPOTENCY_CONFLICT'; end if;
     else
       if not online then raise exception 'WORKER_OFFLINE'; end if;
       if c.verified_at is null or c.verified_at<=t-interval '24 hours' then raise exception 'KEY_UNVERIFIED'; end if;
       if j.expires_at<=t then raise exception 'PREVIEW_EXPIRED'; end if;
       if j.status<>'ready' then raise exception 'INVALID_STATE'; end if;
       if j.estimated_cost_usd is distinct from 0 then raise exception 'BUDGET_EXCEEDED'; end if;
       if exists(select 1 from qal_bq.jobs where approval_id=aid) then raise exception 'IDEMPOTENCY_CONFLICT'; end if;
       if exists(select 1 from qal_bq.jobs where workspace_id=w and org_id=o and status='review'
          and budget_state='held') then raise exception 'REVIEW_REQUIRED'; end if;

       -- Count pending reservations towards all limits in their original UTC billing month.
       -- Consume the same locked organization ledger as the existing quota RPC.
       m:=date_trunc('month',t at time zone 'UTC')::date;
       select monthly_shot_quota into quota from qal.organizations where id=o for share;
       if quota is null then raise exception 'FORBIDDEN'; end if;
       select coalesce(sum(shots),0), coalesce(sum(shots) filter(where user_id=u),0)
         into work_shots,user_shots from qal_bq.jobs
         where org_id=o and workspace_id=w and charged_month=m;
       if work_shots+j.shots>49152 or user_shots+j.shots>16384 then raise exception 'QUOTA_EXCEEDED'; end if;
       insert into qal.org_usage_ledger(org_id,period_month) values(o,m)
         on conflict(org_id,period_month) do nothing;
       update qal.org_usage_ledger set shots_used=shots_used+j.shots,requests_count=requests_count+1,updated_at=t
         where org_id=o and period_month=m and shots_used+j.shots<=quota;
       if not found then raise exception 'QUOTA_EXCEEDED'; end if;
       update qal_bq.jobs set status='queued',approval_id=aid,approved_at=t,charged_month=m,budget_state='reserved',
         retries=0,next_at=t where id=jid;
     end if;
   end if;
 end if;

 -- Only white-listed metadata is returned. No source or ciphertext in the history listing.
 select * into c from qal_bq.credentials where user_id=u and org_id=o and workspace_id=w and revoked_at is null;
 select coalesce(jsonb_agg(qal_bq.display(s.r) order by (s.r).created_at desc,(s.r).id),'[]'::jsonb)
    into result_set from (
      select x as r from qal_bq.jobs x where x.user_id=u and x.org_id=o and x.workspace_id=w
         and qal_bq.allowed(u,o,w,x.project_id)
      order by x.created_at desc,x.id limit 25) s;
 return jsonb_build_object('online',online,'credential',case when c.version is null then null else
    jsonb_build_object('version',c.version,'label',c.label,'fingerprint',c.fingerprint,
      'verifiedAt',case when c.verified_at>t-interval '24 hours' then c.verified_at end) end,
   'jobs',result_set)
   || case when jid is null then '{}'::jsonb else jsonb_build_object('jobId',jid) end;
exception
 when unique_violation then raise exception 'IDEMPOTENCY_CONFLICT';
 when data_exception or check_violation or not_null_violation then raise exception 'INVALID_REQUEST';
end
$$;

revoke all on all functions in schema qal_bq from public, qal_app, qal_import, qal_worker, qal_bq_worker;

create function qal.bluequbit_personal(action text, data jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if action is null or action not in ('status','receipt','save','disconnect','test','preview','approve','cancel')
      or qal.actor() is null or data->>'userId' is distinct from qal.actor()::text
      or not qal.horus_eligible() or not qal.allowed((data->>'orgId')::uuid,true) then
    raise exception 'FORBIDDEN';
  end if;
  return qal_bq.dispatch(action, data);
end $$;
create function qal.bluequbit_worker(action text, data jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if action is null or action not in ('claim','credential','mark','finish') then
    raise exception 'FORBIDDEN';
  end if;
  return qal_bq.dispatch(action, data);
end $$;
revoke all on function qal.bluequbit_personal(text,jsonb), qal.bluequbit_worker(text,jsonb)
  from public, qal_app, qal_import, qal_worker, qal_bq_worker;
grant execute on function qal.bluequbit_personal(text,jsonb) to qal_app;
grant execute on function qal.bluequbit_worker(text,jsonb) to qal_bq_worker;

-- Restore the authoritative engine field without deriving it from user-supplied
-- args. Leave historical rows unknown until an explicit evidence import.
alter table qal.cli_runs add column engine_id text check (length(engine_id) between 1 and 128);
create policy engine_worker_only on qal.cli_runs as restrictive for insert to qal_app
  with check (engine_id is null);

-- 64 KiB of UTF-8 source can expand up to sixfold as escaped JSON. Preserve the
-- old limit for argv, accept the larger envelope only for a frozen snapshot.
alter table qal.cli_job_queue drop constraint cli_job_queue_args_check,
  add constraint cli_job_queue_args_check check (
    octet_length(args::text)<=65536 or (
      octet_length(args::text)<=524288 and jsonb_typeof(args)='object'
      and jsonb_typeof(args->'argv')='array' and octet_length((args->'argv')::text)<=65536
      and jsonb_typeof(args#>'{input,content}')='string'
      and octet_length(args#>>'{input,content}')<=65536
      and args#>>'{input,sha256}'=encode(sha256(convert_to(args#>>'{input,content}','UTF8')),'hex')
    ) is true
  );

-- Replace the generic queue grants. A stale job stays running until the sandbox
-- arbitrates the identical run ID. Never move an unknown outcome back to queued.
revoke execute on function qal.claim_next_cli_job(text,integer),
  qal.finish_cli_job(uuid,text,text,integer,text,text,text,text,integer),
  qal.reclaim_stale_cli_jobs(interval) from qal_worker;

create function qal.lease_simulation(worker text, cap integer, stale_seconds integer)
returns setof qal.cli_job_queue language plpgsql security definer set search_path=pg_catalog as $$
declare selected uuid;
begin
  if worker is null or worker !~ '^[A-Za-z0-9._:-]{1,120}$' then
    raise exception 'invalid worker id' using errcode='22023';
  end if;
  -- Serialize the count + lease update only. No lock spans sandbox I/O.
  perform pg_advisory_xact_lock(hashtextextended('qal.lease_simulation',1));
  select id into selected from qal.cli_job_queue q
    where q.governance_tier=1 and q.command in ('compile','sim','inspect')
      and q.args#>>'{argv,0}'=q.command
      and qal_bq.allowed(q.requested_by,q.org_id,q.workspace_id,null)
      and (case when stale_seconds is null then
        q.status='queued' and q.attempt_count < q.max_attempts
        and (select count(*) from qal.cli_job_queue r where r.org_id=q.org_id and r.status='running')
             < greatest(1,least(cap,16))
      else q.status='running' and q.started_at < now()-make_interval(secs=>greatest(5,stale_seconds))
      end)
    order by case when stale_seconds is null then created_at else started_at end,id
    for update skip locked limit 1;
  if selected is null then return; end if;
  return query update qal.cli_job_queue set status='running',worker_id=worker,started_at=clock_timestamp(),
    attempt_count=attempt_count+(case when stale_seconds is null then 1 else 0 end)
    where id=selected returning *;
end $$;

create function qal.simulation_progress(job uuid, worker text, change jsonb)
returns qal.cli_job_queue language plpgsql security definer set search_path=pg_catalog as $$
declare
  j qal.cli_job_queue;
  outcome text := change->>'status';
begin
  select * into j from qal.cli_job_queue where id=job and status='running'
    and worker_id=worker and governance_tier=1 and command in ('compile','sim','inspect') for update;
  if not found then raise exception 'job lease expired' using errcode='55000'; end if;
  if change is null then return j; end if;
  if outcome is null then
    update qal.cli_job_queue set started_at=clock_timestamp(),
      error_message=coalesce(left(change->>'error_message',1000),error_message)
      where id=job returning * into j;
    return j;
  end if;
  if outcome not in ('completed','dead_letter','queued')
    or (outcome='completed' and (
      change->>'exit_code' is distinct from '0'
      or coalesce(change->>'result_sha256','') !~ '^[a-f0-9]{64}$'
      or coalesce(change->>'artifact_sha256','') !~ '^[a-f0-9]{64}$'
    )) then raise exception 'invalid outcome' using errcode='22023'; end if;
  update qal.cli_job_queue set status=outcome,exit_code=(change->>'exit_code')::integer,
    stdout_excerpt=left(coalesce(change->>'stdout_excerpt',''),8192),
    stderr_excerpt=left(coalesce(change->>'stderr_excerpt',''),4096),
    error_message=left(change->>'error_message',4000),artifact_sha256=change->>'artifact_sha256',
    worker_id=case when outcome<>'queued' then worker end,
    completed_at=case when outcome<>'queued' then clock_timestamp() end
    where id=job returning * into j;
  if outcome='completed' then
    insert into qal.cli_runs(id,org_id,workspace_id,project_id,actor_id,command,args,governance_tier,
      exit_code,stdout_excerpt,stderr_excerpt,artifact_sha256,evidence_class,hardware,engine_id,duration_ms)
    values (j.id,j.org_id,j.workspace_id,j.project_id,j.requested_by,j.command,
      jsonb_build_object('argv',j.args->'argv','input_sha256',j.args#>>'{input,sha256}',
        'engine','OSIRIS_NODE_BETA','result_sha256',change->>'result_sha256'),1,
      j.exit_code,j.stdout_excerpt,j.stderr_excerpt,j.artifact_sha256,'SIMULATED',false,
      'OSIRIS_NODE_BETA',(change->>'duration_ms')::integer);
  end if;
  return j;
end $$;
revoke all on function qal.lease_simulation(text,integer,integer), qal.simulation_progress(uuid,text,jsonb)
  from public, qal_app, qal_import, qal_bq_worker;
grant execute on function qal.lease_simulation(text,integer,integer), qal.simulation_progress(uuid,text,jsonb)
  to qal_worker;
commit;
