-- =============================================================================
-- PROPOSAL v2 (+ public wrappers, section 10). NOT APPLIED TO PRODUCTION. Needs owner approval before it goes into supabase/migrations/ or near production.
-- Tested only on a disposable PGlite database: proposals/test_cli_runs_execution_identity.mjs
-- Requires PostgreSQL 15+ (ON DELETE SET NULL (column list)); production reports Postgres 17.
--
-- Run lifecycle after this migration (the route change that uses it is NOT written yet):
--   1. reserve   private.reserve_cli_run, called by the server with the backend role BEFORE anything is dispatched.
--                One transaction: checks that the actor is a member, that the project belongs to the run's
--                org and workspace, and that the browser's expected input hash equals the stored source. It
--                freezes those bytes in cli_run_inputs and binds request_sha256. The run id is generated here;
--                clients never choose it. It is keyed by (org_id, idempotency_key), so another tenant's key can
--                never collide, and a repeated submission returns the same run.
--   2. dispatch  the server sends exactly the cli_run_inputs bytes to the worker, under the reserved run id.
--   3. transition private.transition_cli_run moves the run through allowed states only. Every move appends a
--                cli_run_events row. Terminal states are immutable.
--   Worker down -> not_dispatched (nothing ran; retryable). Lost connection -> unknown (may have run; a retry
--   re-dispatches the same run id and the worker replays the result). Neither is ever labelled REFUSED.
--
-- Separate facts, separate columns: execution_status, evidence_class ('NONE' added; legacy 'REFUSED' kept on
-- old rows only), error_code, input_manifest_sha256, request_sha256, idempotency_key.
-- Historical rows are not rewritten or relabelled. Tenant-consistency FKs are added NOT VALID (they bind every
-- new or changed row immediately) and validated separately after a read-only pre-check.
-- =============================================================================

begin;

-- 1. Parents expose the composite keys children reference. org_id and workspace_id stay NOT NULL.
alter table public.workspaces add constraint workspaces_org_id_id_key unique (org_id, id);
alter table public.projects add constraint projects_org_ws_id_key unique (org_id, workspace_id, id);

-- 2. Status, evidence, error and identity.
alter table public.cli_runs
  add column execution_status text check (execution_status in
    ('queued', 'dispatched', 'not_dispatched', 'running', 'succeeded', 'failed', 'rejected', 'cancelled', 'unknown')),
  add column error_code text check (error_code ~ '^[A-Z][A-Z0-9_]{1,63}$'),
  add column input_manifest_sha256 text check (input_manifest_sha256 ~ '^[0-9a-f]{64}$'),
  add column request_sha256 text check (request_sha256 ~ '^[0-9a-f]{64}$'),
  add column idempotency_key text check (char_length(idempotency_key) between 8 and 128),
  add column updated_at timestamptz;

alter table public.cli_runs drop constraint cli_runs_evidence_class_check;
alter table public.cli_runs add constraint cli_runs_evidence_class_check
  check (evidence_class in ('NONE', 'SIMULATED', 'HARDWARE_SUBMITTED', 'REFUSED'));
-- Legacy rows (execution_status null) keep their labels. New rows: evidence only for a succeeded run.
alter table public.cli_runs add constraint cli_runs_new_rows_classified check (
  execution_status is null
  or (evidence_class <> 'REFUSED'
      and request_sha256 is not null
      and idempotency_key is not null
      and (evidence_class = 'NONE') = (execution_status <> 'succeeded'))
);

create unique index cli_runs_org_idempotency_key on public.cli_runs (org_id, idempotency_key) where idempotency_key is not null;
alter table public.cli_runs add constraint cli_runs_org_id_id_key unique (org_id, id);

-- 3. Tenant-consistent relationships. The workspace pair is checked on every row; the project triple is checked
--    when project_id is present (MATCH SIMPLE). Both are needed: with a null project_id the triple checks nothing.
alter table public.cli_runs add constraint cli_runs_workspace_same_org
  foreign key (org_id, workspace_id) references public.workspaces (org_id, id) on delete cascade not valid;
alter table public.cli_runs add constraint cli_runs_project_same_org
  foreign key (org_id, workspace_id, project_id) references public.projects (org_id, workspace_id, id)
  on delete set null (project_id) not valid;

-- 4. Immutable input snapshot: the exact bytes a run was reserved with. The hash is checked by the database.
create table public.cli_run_inputs (
  run_id uuid not null,
  org_id uuid not null,
  path text not null check (path ~ '^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*$'),
  sha256 text not null,
  content text not null check (octet_length(content) <= 65536),
  primary key (run_id, path),
  foreign key (org_id, run_id) references public.cli_runs (org_id, id) on delete cascade,
  check (sha256 = encode(sha256(convert_to(content, 'UTF8')), 'hex'))
);

-- 5. Append-only lifecycle events.
create table public.cli_run_events (
  id bigint generated always as identity primary key,
  run_id uuid not null,
  org_id uuid not null,
  from_status text,
  to_status text not null,
  error_code text,
  at timestamptz not null default now(),
  foreign key (org_id, run_id) references public.cli_runs (org_id, id) on delete cascade
);
create index cli_run_events_run on public.cli_run_events (run_id, id);

alter table public.cli_run_inputs enable row level security;
alter table public.cli_run_events enable row level security;
create policy cli_run_inputs_select on public.cli_run_inputs for select to authenticated using ((select public.is_org_member(org_id)));
create policy cli_run_events_select on public.cli_run_events for select to authenticated using ((select public.is_org_member(org_id)));

-- 6. Table privileges: members read; nobody but the definer functions writes.
revoke all on public.cli_run_inputs, public.cli_run_events from public, anon, authenticated;
grant select on public.cli_run_inputs, public.cli_run_events to authenticated;
revoke insert, update, delete, truncate on public.cli_runs from public, anon, authenticated;
drop policy if exists cli_runs_insert on public.cli_runs;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- 7. Reserve before dispatch. Raises (and writes nothing) for: non-member actor, missing/archived/foreign
--    project, missing expected hash, stale expected hash. Returns the existing run for a repeated key.
create or replace function private.reserve_cli_run(r jsonb)
returns table (run_id uuid, reserved boolean, conflict boolean, execution_status text, input_manifest_sha256 text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid := (r ->> 'org_id')::uuid;
  v_ws uuid := (r ->> 'workspace_id')::uuid;
  v_project uuid := (r ->> 'project_id')::uuid;
  v_actor uuid := (r ->> 'actor_id')::uuid;
  v_key text := r ->> 'idempotency_key';
  v_req text := r ->> 'request_sha256';
  v_file text := r ->> 'file';
  v_expected text := r ->> 'expected_input_sha256';
  v_source text;
  v_hash text;
  v_manifest text;
  v_id uuid;
  v_row record;
begin
  if not exists (select 1 from public.organization_members m
                 where m.org_id = v_org and m.user_id = v_actor and m.role in ('owner', 'admin', 'operator', 'member')) then
    raise exception 'ACTOR_NOT_MEMBER' using errcode = '42501';
  end if;
  if v_key is null or v_req is null then
    raise exception 'IDEMPOTENCY_REQUIRED' using errcode = '22023';
  end if;

  select c.id, c.request_sha256, c.execution_status, c.input_manifest_sha256 into v_row
    from public.cli_runs c where c.org_id = v_org and c.idempotency_key = v_key;
  if found then
    run_id := v_row.id; reserved := false; conflict := v_row.request_sha256 is distinct from v_req;
    execution_status := v_row.execution_status; input_manifest_sha256 := v_row.input_manifest_sha256;
    return next; return;
  end if;

  if v_project is not null and v_file is not null then
    select p.source_code into v_source from public.projects p
      where p.id = v_project and p.org_id = v_org and p.workspace_id = v_ws and not p.archived
      for share;
    if not found then raise exception 'INPUT_NOT_FOUND' using errcode = 'P0002'; end if;
    v_hash := encode(sha256(convert_to(v_source, 'UTF8')), 'hex');
    if v_expected is null then raise exception 'INPUT_HASH_REQUIRED' using errcode = '22023'; end if;
    if v_hash <> v_expected then raise exception 'INPUT_REVISION_MISMATCH' using errcode = '40001'; end if;
    v_manifest := encode(sha256(convert_to(v_hash || '  ' || v_file || E'\n', 'UTF8')), 'hex');
  end if;

  insert into public.cli_runs (org_id, workspace_id, project_id, actor_id, command, args, governance_tier, approved_by,
    evidence_class, shots_used, execution_status, input_manifest_sha256, request_sha256, idempotency_key, updated_at)
  values (v_org, v_ws, v_project, v_actor, r ->> 'command', coalesce(r -> 'args', '[]'::jsonb),
    (r ->> 'governance_tier')::smallint, (r ->> 'approved_by')::uuid,
    'NONE', 0, 'queued', v_manifest, v_req, v_key, now())
  on conflict (org_id, idempotency_key) where idempotency_key is not null do nothing
  returning id into v_id;

  if v_id is null then  -- a concurrent identical reservation won; report it like any repeated key
    select c.id, c.request_sha256, c.execution_status, c.input_manifest_sha256 into v_row
      from public.cli_runs c where c.org_id = v_org and c.idempotency_key = v_key;
    run_id := v_row.id; reserved := false; conflict := v_row.request_sha256 is distinct from v_req;
    execution_status := v_row.execution_status; input_manifest_sha256 := v_row.input_manifest_sha256;
    return next; return;
  end if;

  if v_source is not null then
    insert into public.cli_run_inputs (run_id, org_id, path, sha256, content) values (v_id, v_org, v_file, v_hash, v_source);
  end if;
  insert into public.cli_run_events (run_id, org_id, from_status, to_status) values (v_id, v_org, null, 'queued');
  run_id := v_id; reserved := true; conflict := false; execution_status := 'queued'; input_manifest_sha256 := v_manifest;
  return next;
end
$$;

-- 8. Allowed transitions only. Results are accepted only with a terminal state, only for the reserved run and
--    request, and never after a terminal state. Evidence rules are enforced by cli_runs_new_rows_classified.
create or replace function private.transition_cli_run(t jsonb)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid := (t ->> 'run_id')::uuid;
  v_to text := t ->> 'to';
  v_row record;
  v_terminal boolean := (t ->> 'to') in ('succeeded', 'failed', 'rejected', 'cancelled');
begin
  select c.org_id, c.request_sha256, c.execution_status into v_row from public.cli_runs c where c.id = v_id for update;
  if not found or v_row.execution_status is null then raise exception 'RUN_NOT_RESERVED' using errcode = 'P0002'; end if;
  if v_row.request_sha256 is distinct from t ->> 'request_sha256' then raise exception 'REQUEST_MISMATCH' using errcode = '42501'; end if;
  if not (
    (v_row.execution_status = 'queued' and v_to in ('dispatched', 'not_dispatched', 'rejected', 'cancelled')) or
    (v_row.execution_status = 'not_dispatched' and v_to in ('dispatched', 'cancelled')) or
    (v_row.execution_status = 'dispatched' and v_to in ('running', 'not_dispatched', 'succeeded', 'failed', 'rejected', 'unknown')) or
    (v_row.execution_status = 'running' and v_to in ('succeeded', 'failed', 'unknown')) or
    (v_row.execution_status = 'unknown' and v_to in ('dispatched', 'succeeded', 'failed', 'rejected'))
  ) then
    raise exception 'TRANSITION_NOT_ALLOWED % -> %', v_row.execution_status, v_to using errcode = '22023';
  end if;

  update public.cli_runs c set
    execution_status = v_to,
    error_code = t ->> 'error_code',
    updated_at = now(),
    exit_code = case when v_terminal then (t ->> 'exit_code')::integer else c.exit_code end,
    stdout_excerpt = case when v_terminal then left(coalesce(t ->> 'stdout_excerpt', ''), 8192) else c.stdout_excerpt end,
    stderr_excerpt = case when v_terminal then left(coalesce(t ->> 'stderr_excerpt', ''), 4096) else c.stderr_excerpt end,
    artifact_sha256 = case when v_terminal then t ->> 'artifact_sha256' else c.artifact_sha256 end,
    evidence_class = case when v_terminal then coalesce(t ->> 'evidence_class', 'NONE') else 'NONE' end,
    hardware = case when v_terminal then coalesce((t ->> 'hardware')::boolean, false) else c.hardware end,
    shots_used = case when v_to = 'succeeded' then coalesce((t ->> 'shots_used')::integer, 0) else 0 end,
    duration_ms = case when v_terminal then (t ->> 'duration_ms')::integer else c.duration_ms end
  where c.id = v_id;
  insert into public.cli_run_events (run_id, org_id, from_status, to_status, error_code)
    values (v_id, v_row.org_id, v_row.execution_status, v_to, t ->> 'error_code');
  return v_to;
end
$$;

-- 9. Only the backend role may call either function. PUBLIC's default EXECUTE grant is removed explicitly.
revoke all on function private.reserve_cli_run(jsonb) from public, anon, authenticated;
revoke all on function private.transition_cli_run(jsonb) from public, anon, authenticated;
grant usage on schema private to service_role;
grant execute on function private.reserve_cli_run(jsonb), private.transition_cli_run(jsonb) to service_role;

-- 10. API entry points. The Data API serves only exposed schemas (public), so the server reaches the private
--     functions through these invoker wrappers. They run as the caller and are executable by service_role only,
--     so anon and signed-in users still cannot reserve or transition runs.
create or replace function public.reserve_cli_run(r jsonb)
returns table (run_id uuid, reserved boolean, conflict boolean, execution_status text, input_manifest_sha256 text)
language sql
security invoker
set search_path = ''
as $$ select * from private.reserve_cli_run(r) $$;

create or replace function public.transition_cli_run(t jsonb)
returns text
language sql
security invoker
set search_path = ''
as $$ select private.transition_cli_run(t) $$;

revoke all on function public.reserve_cli_run(jsonb) from public, anon, authenticated;
revoke all on function public.transition_cli_run(jsonb) from public, anon, authenticated;
grant execute on function public.reserve_cli_run(jsonb), public.transition_cli_run(jsonb) to service_role;

commit;

-- =============================================================================
-- PRE-CHECK before step VALIDATE (read-only). Each query must return zero rows; any row needs a reviewed
-- decision, never an automatic rewrite.
--   select id from public.cli_runs c where not exists
--     (select 1 from public.workspaces w where w.id = c.workspace_id and w.org_id = c.org_id);
--   select id from public.cli_runs c where c.project_id is not null and not exists
--     (select 1 from public.projects p where p.id = c.project_id and p.org_id = c.org_id and p.workspace_id = c.workspace_id);
--
-- VALIDATE, separately, after the pre-check is clean:
--   alter table public.cli_runs validate constraint cli_runs_workspace_same_org;
--   alter table public.cli_runs validate constraint cli_runs_project_same_org;
--
-- ROLLBACK (restores the current schema; reservations, inputs and events written after the migration are lost):
--   begin;
--   drop function if exists public.transition_cli_run(jsonb);
--   drop function if exists public.reserve_cli_run(jsonb);
--   drop function if exists private.transition_cli_run(jsonb);
--   drop function if exists private.reserve_cli_run(jsonb);
--   drop table if exists public.cli_run_events;
--   drop table if exists public.cli_run_inputs;
--   grant insert on public.cli_runs to authenticated;
--   create policy cli_runs_insert on public.cli_runs for insert to authenticated with check (
--     (select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member'])) and (select auth.uid()) = actor_id);
--   alter table public.cli_runs drop constraint if exists cli_runs_project_same_org,
--     drop constraint if exists cli_runs_workspace_same_org, drop constraint if exists cli_runs_org_id_id_key,
--     drop constraint if exists cli_runs_new_rows_classified;
--   -- No run row is deleted. Rows created after the migration without evidence are relabelled 'REFUSED', the
--   -- only "no evidence" label the old schema has (after the new checks are dropped, before the old one returns).
--   update public.cli_runs set evidence_class = 'REFUSED' where evidence_class = 'NONE';
--   drop index if exists public.cli_runs_org_idempotency_key;
--   alter table public.cli_runs drop constraint cli_runs_evidence_class_check;
--   alter table public.cli_runs add constraint cli_runs_evidence_class_check
--     check (evidence_class in ('SIMULATED', 'HARDWARE_SUBMITTED', 'REFUSED'));
--   alter table public.cli_runs drop column execution_status, drop column error_code, drop column updated_at,
--     drop column input_manifest_sha256, drop column request_sha256, drop column idempotency_key;
--   alter table public.projects drop constraint projects_org_ws_id_key;
--   alter table public.workspaces drop constraint workspaces_org_id_id_key;
--   commit;
-- =============================================================================
