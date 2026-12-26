-- PostgreSQL 15+ on Neon. Apply once after 005 as the migrator.
-- Phase 2 of the Supabase retirement: the provider-key vault, CLI runs, the
-- single-use approval ledger, monthly usage and the CLI job queue.
-- Same rules as the Supabase policies, enforced for qal_app by RLS. The queue
-- worker gets its own role, qal_worker, that can only call three functions.
begin;
set local lock_timeout = '5s';

do $$
begin
  if not exists (select from pg_roles where rolname = 'qal_worker') then
    create role qal_worker nologin nosuperuser nobypassrls;
  elsif exists (select from pg_roles where rolname = 'qal_worker' and
                (rolsuper or rolbypassrls or rolcanlogin or rolcreaterole or rolcreatedb)) then
    raise exception 'unsafe existing qal_worker';
  end if;
end $$;
grant usage on schema qal to qal_worker;

create function qal.has_role(tenant uuid, roles text[]) returns boolean
language sql stable set search_path=pg_catalog as $$
  select coalesce(qal.role_in(tenant) = any(roles), false)
$$;

-- Encrypted provider credentials. Ciphertext is sealed by the app's vault key
-- before it reaches the database; the database never sees plaintext.
create table qal.tenant_provider_secrets (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references qal.organizations(id) on delete cascade,
  provider text not null check (provider in ('github','zenodo','ibm_quantum','ionq','aws_braket',
    'quantinuum_nexus','bluequbit','openai','anthropic','mistral','google')),
  auth_kind text not null default 'oauth' check (auth_kind in ('oauth','api_key')),
  label text not null default '' check (char_length(label) <= 200),
  encrypted_access_token text not null check (char_length(encrypted_access_token) <= 16384),
  encrypted_refresh_token text check (char_length(encrypted_refresh_token) <= 16384),
  key_fingerprint text not null default '',
  scopes text,
  config jsonb not null default '{}'::jsonb check (octet_length(config::text) <= 16384),
  expires_at timestamptz,
  connected_by uuid not null,
  updated_at timestamptz not null default now(),
  revoked_at timestamptz,
  unique (org_id, provider)
);

create table qal.cli_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references qal.organizations(id) on delete cascade,
  workspace_id uuid not null references qal.workspaces(id) on delete cascade,
  project_id uuid,
  task_id uuid,
  actor_id uuid not null,
  command text not null check (char_length(command) <= 200),
  args jsonb not null default '[]'::jsonb check (octet_length(args::text) <= 65536),
  governance_tier smallint not null check (governance_tier in (1,2,3)),
  approved_by uuid,
  exit_code integer,
  stdout_excerpt text not null default '' check (char_length(stdout_excerpt) <= 65536),
  stderr_excerpt text not null default '' check (char_length(stderr_excerpt) <= 65536),
  artifact_sha256 text check (artifact_sha256 is null or artifact_sha256 ~ '^[0-9a-f]{64}$'),
  evidence_class text not null default 'SIMULATED' check (evidence_class in ('SIMULATED','HARDWARE_SUBMITTED','REFUSED')),
  hardware boolean not null default false,
  shots_used integer not null default 0 check (shots_used >= 0),
  duration_ms integer check (duration_ms is null or duration_ms >= 0),
  created_at timestamptz not null default now()
);
create index cli_runs_org_created on qal.cli_runs (org_id, created_at desc);

create table qal.approval_tokens_used (
  jti uuid primary key,
  org_id uuid not null references qal.organizations(id) on delete cascade,
  user_id uuid not null,
  command text not null,
  args_hash text not null check (args_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  consumed_at timestamptz not null default now()
);
create index approval_tokens_org on qal.approval_tokens_used (org_id, consumed_at desc);

create table qal.org_usage_ledger (
  org_id uuid not null references qal.organizations(id) on delete cascade,
  period_month date not null,
  shots_used bigint not null default 0 check (shots_used >= 0),
  cpu_ms_used bigint not null default 0 check (cpu_ms_used >= 0),
  tokens_used bigint not null default 0 check (tokens_used >= 0),
  requests_count integer not null default 0 check (requests_count >= 0),
  updated_at timestamptz not null default now(),
  primary key (org_id, period_month)
);

create table qal.cli_job_queue (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references qal.organizations(id) on delete cascade,
  workspace_id uuid not null references qal.workspaces(id) on delete cascade,
  project_id uuid,
  command text not null check (char_length(command) <= 200),
  args jsonb not null default '[]'::jsonb check (octet_length(args::text) <= 65536),
  governance_tier smallint not null check (governance_tier in (1,2,3)),
  plugin_slug text,
  status text not null default 'queued' check (status in ('queued','running','completed','failed','cancelled','dead_letter')),
  max_attempts integer not null default 3 check (max_attempts between 1 and 5),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  worker_id text,
  exit_code integer,
  stdout_excerpt text not null default '',
  stderr_excerpt text not null default '',
  artifact_sha256 text check (artifact_sha256 is null or artifact_sha256 ~ '^[0-9a-f]{64}$'),
  capsule_sha256 text check (capsule_sha256 is null or capsule_sha256 ~ '^[0-9a-f]{64}$'),
  target_node_id text,
  error_message text,
  requested_by uuid not null,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz
);
create index cli_job_queue_pending on qal.cli_job_queue (status, created_at) where status in ('queued','running');
create index cli_job_queue_org on qal.cli_job_queue (org_id, created_at desc);

do $$
declare t regclass;
begin
  foreach t in array array['qal.tenant_provider_secrets','qal.cli_runs','qal.approval_tokens_used',
      'qal.org_usage_ledger','qal.cli_job_queue']::regclass[] loop
    execute format('alter table %s enable row level security', t);
    execute format('alter table %s force row level security', t);
    execute format('revoke all on %s from public, qal_app, qal_import, qal_worker', t);
  end loop;
end $$;

-- Vault: members read active rows (server-side only; routes never return
-- ciphertext); owners and admins create, replace and remove.
grant select, insert, delete on qal.tenant_provider_secrets to qal_app;
grant update (auth_kind, label, encrypted_access_token, encrypted_refresh_token, key_fingerprint, scopes,
  config, expires_at, connected_by, updated_at, revoked_at) on qal.tenant_provider_secrets to qal_app;
create policy member_read on qal.tenant_provider_secrets for select to qal_app
  using (qal.allowed(org_id, false) and (revoked_at is null or qal.administers(org_id)));
create policy admin_insert on qal.tenant_provider_secrets for insert to qal_app
  with check (qal.administers(org_id) and connected_by = qal.actor());
create policy admin_update on qal.tenant_provider_secrets for update to qal_app
  using (qal.administers(org_id)) with check (qal.administers(org_id) and connected_by = qal.actor());
create policy admin_delete on qal.tenant_provider_secrets for delete to qal_app using (qal.administers(org_id));

-- Runs: members read; writers record their own runs. Append-only.
grant select, insert on qal.cli_runs to qal_app;
create policy member_read on qal.cli_runs for select to qal_app using (qal.allowed(org_id, false));
create policy self_insert on qal.cli_runs for insert to qal_app
  with check (qal.allowed(org_id, true) and actor_id = qal.actor());
create trigger immutable before update or delete or truncate on qal.cli_runs
  for each statement execute function qal.immutable();

-- Approval tokens: a token is spent once, by the user it was issued to.
grant select, insert on qal.approval_tokens_used to qal_app;
create policy member_read on qal.approval_tokens_used for select to qal_app using (qal.allowed(org_id, false));
create policy self_insert on qal.approval_tokens_used for insert to qal_app
  with check (qal.allowed(org_id, false) and user_id = qal.actor());
create trigger immutable before update or delete or truncate on qal.approval_tokens_used
  for each statement execute function qal.immutable();

-- Usage: members read. Only consume_org_quota writes.
grant select on qal.org_usage_ledger to qal_app;
create policy member_read on qal.org_usage_ledger for select to qal_app using (qal.allowed(org_id, false));

-- Queue: members read; writers enqueue as themselves and may only cancel a
-- queued job. Workers change jobs only through the functions below.
grant select, insert on qal.cli_job_queue to qal_app;
grant update (status, completed_at) on qal.cli_job_queue to qal_app;
create policy member_read on qal.cli_job_queue for select to qal_app using (qal.allowed(org_id, false));
create policy self_insert on qal.cli_job_queue for insert to qal_app
  with check (qal.allowed(org_id, true) and requested_by = qal.actor()
    and status = 'queued' and attempt_count = 0 and worker_id is null);
create policy cancel_queued on qal.cli_job_queue for update to qal_app
  using (qal.allowed(org_id, true) and status = 'queued')
  with check (qal.allowed(org_id, true) and status = 'cancelled');

-- Atomic monthly quota check and charge, as in Supabase.
create function qal.consume_org_quota(target_org_id uuid, add_shots integer default 0,
    add_cpu_ms integer default 0, add_tokens integer default 0)
returns table (allowed boolean, shots_used bigint, monthly_shot_quota integer, tokens_used bigint,
  monthly_token_quota integer, cpu_ms_used bigint)
language plpgsql security definer set search_path=pg_catalog as $$
declare
  v_month date := date_trunc('month', now() at time zone 'utc')::date;
  v_shot_quota integer; v_token_quota integer;
  v_shots bigint; v_tokens bigint; v_cpu bigint;
begin
  if not qal.allowed(target_org_id, false) or not qal.horus_eligible() then
    raise exception 'Organization access denied' using errcode = '42501';
  end if;
  if add_shots < 0 or add_cpu_ms < 0 or add_tokens < 0 then
    raise exception 'Quota deltas must be non-negative' using errcode = '22023';
  end if;
  select o.monthly_shot_quota, o.monthly_token_quota into v_shot_quota, v_token_quota
    from qal.organizations o where o.id = target_org_id for share;
  if not found then raise exception 'Organization not found' using errcode = '42704'; end if;
  insert into qal.org_usage_ledger (org_id, period_month) values (target_org_id, v_month)
    on conflict (org_id, period_month) do nothing;
  select l.shots_used, l.tokens_used, l.cpu_ms_used into v_shots, v_tokens, v_cpu
    from qal.org_usage_ledger l where l.org_id = target_org_id and l.period_month = v_month for update;
  if v_shots + add_shots > v_shot_quota or v_tokens + add_tokens > v_token_quota then
    return query select false, v_shots, v_shot_quota, v_tokens, v_token_quota, v_cpu;
    return;
  end if;
  update qal.org_usage_ledger l set shots_used = l.shots_used + add_shots,
      cpu_ms_used = l.cpu_ms_used + add_cpu_ms, tokens_used = l.tokens_used + add_tokens,
      requests_count = l.requests_count + 1, updated_at = now()
    where l.org_id = target_org_id and l.period_month = v_month
    returning l.shots_used, l.tokens_used, l.cpu_ms_used into v_shots, v_tokens, v_cpu;
  return query select true, v_shots, v_shot_quota, v_tokens, v_token_quota, v_cpu;
end $$;
revoke all on function qal.consume_org_quota(uuid, integer, integer, integer) from public, qal_import, qal_worker;
grant execute on function qal.consume_org_quota(uuid, integer, integer, integer) to qal_app;

-- Worker: claim the oldest queued job under a per-organization running cap.
create function qal.claim_next_cli_job(p_worker_id text, p_max_org_concurrency integer default 4)
returns setof qal.cli_job_queue
language plpgsql security definer set search_path=pg_catalog as $$
declare v_job uuid;
begin
  if p_worker_id is null or p_worker_id !~ '^[A-Za-z0-9._:-]{1,120}$' then
    raise exception 'invalid worker id' using errcode = '22023';
  end if;
  select q.id into v_job from qal.cli_job_queue q
   where q.status = 'queued' and q.attempt_count < q.max_attempts
     and (select count(*) from qal.cli_job_queue r where r.org_id = q.org_id and r.status = 'running')
         < greatest(1, least(p_max_org_concurrency, 16))
   order by q.created_at for update skip locked limit 1;
  if v_job is null then return; end if;
  return query update qal.cli_job_queue set status = 'running', worker_id = p_worker_id,
      attempt_count = attempt_count + 1, started_at = now()
    where id = v_job returning *;
end $$;

-- Worker: finish a job it holds, and record the run in the same transaction.
create function qal.finish_cli_job(p_job_id uuid, p_worker_id text, p_status text, p_exit_code integer,
    p_stdout text, p_stderr text, p_artifact_sha256 text, p_error text, p_duration_ms integer)
returns qal.cli_job_queue
language plpgsql security definer set search_path=pg_catalog as $$
declare j qal.cli_job_queue;
begin
  if p_status not in ('completed','failed','dead_letter','queued') then
    raise exception 'invalid status' using errcode = '22023';
  end if;
  update qal.cli_job_queue set status = p_status, exit_code = p_exit_code,
      stdout_excerpt = left(coalesce(p_stdout, ''), 65536), stderr_excerpt = left(coalesce(p_stderr, ''), 65536),
      artifact_sha256 = p_artifact_sha256, error_message = left(p_error, 4000),
      completed_at = case when p_status = 'queued' then null else now() end,
      worker_id = case when p_status = 'queued' then null else worker_id end
    where id = p_job_id and status = 'running' and worker_id = p_worker_id
    returning * into j;
  if j.id is null then raise exception 'job not held by this worker' using errcode = '55000'; end if;
  if p_status in ('completed','failed') then
    insert into qal.cli_runs (org_id, workspace_id, project_id, actor_id, command, args, governance_tier,
        exit_code, stdout_excerpt, stderr_excerpt, artifact_sha256, evidence_class, duration_ms)
      values (j.org_id, j.workspace_id, j.project_id, j.requested_by, j.command, j.args, j.governance_tier,
        j.exit_code, j.stdout_excerpt, j.stderr_excerpt, j.artifact_sha256, 'SIMULATED', p_duration_ms);
  end if;
  return j;
end $$;

-- Worker: put jobs stuck in running back in the queue, or dead-letter them.
create function qal.reclaim_stale_cli_jobs(p_older_than interval default interval '15 minutes')
returns setof qal.cli_job_queue
language sql security definer set search_path=pg_catalog as $$
  update qal.cli_job_queue set
      status = case when attempt_count >= max_attempts then 'dead_letter' else 'queued' end,
      worker_id = null, started_at = null,
      error_message = 'reclaimed after worker timeout'
    where id in (select id from qal.cli_job_queue where status = 'running'
                  and started_at < now() - greatest(p_older_than, interval '1 minute')
                  order by started_at limit 50 for update skip locked)
  returning *
$$;

revoke all on function qal.claim_next_cli_job(text, integer), qal.finish_cli_job(uuid, text, text, integer,
  text, text, text, text, integer), qal.reclaim_stale_cli_jobs(interval) from public, qal_app, qal_import;
grant execute on function qal.claim_next_cli_job(text, integer), qal.finish_cli_job(uuid, text, text, integer,
  text, text, text, text, integer), qal.reclaim_stale_cli_jobs(interval) to qal_worker;
revoke all on function qal.has_role(uuid, text[]) from public;
grant execute on function qal.has_role(uuid, text[]) to qal_app;

-- Phase 4 copy, per organization, as for 005.
grant select, insert on qal.tenant_provider_secrets, qal.cli_runs, qal.approval_tokens_used,
  qal.org_usage_ledger, qal.cli_job_queue to qal_import;
do $$
declare t regclass;
begin
  foreach t in array array['qal.tenant_provider_secrets','qal.cli_runs','qal.approval_tokens_used',
      'qal.org_usage_ledger','qal.cli_job_queue']::regclass[] loop
    execute format('create policy import_read on %s for select to qal_import
      using (org_id = nullif(current_setting(''qal.import_org'', true), '''')::uuid)', t);
    execute format('create policy import_insert on %s for insert to qal_import
      with check (org_id = nullif(current_setting(''qal.import_org'', true), '''')::uuid)', t);
  end loop;
end $$;
commit;
