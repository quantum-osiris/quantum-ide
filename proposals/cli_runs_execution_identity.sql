-- =============================================================================
-- PROPOSAL. NOT APPLIED. Needs owner approval before it goes into supabase/migrations/ or near production.
-- Tested only on a disposable PGlite database: proposals/test_cli_runs_execution_identity.mjs
-- Requires PostgreSQL 15+ (ON DELETE SET NULL (column list)).
--
-- What it changes in cli_runs, the run ledger:
--   1. Separate fields for separate facts:
--        execution_status  what is known about the execution (null on legacy rows: not recorded)
--        evidence_class    what kind of evidence the row is ('NONE' added; legacy 'REFUSED' kept as written)
--        error_code        machine-readable failure reason
--      'UNKNOWN' is an execution status, never an evidence class.
--   2. Structured identity instead of a line in stdout:
--        input_manifest_sha256  sha256 of the canonical manifest of delivered inputs
--        request_sha256         sha256 of the accepted request (tenant, project, command, argv, manifest)
--        idempotency_key        caller's submission key, unique per organization
--   3. Tenant-consistent foreign keys: a run's workspace and project must belong to the run's organization.
--   4. Run records are written only through private.record_cli_run, which only the server's service role
--      can call. Today any org member can insert a 'SIMULATED' row with invented output via the REST API.
--
-- Historical rows are not rewritten or relabelled. New constraints are added NOT VALID: they bind every new
-- or changed row immediately, and are validated separately (step 5) after the pre-check finds no violations.
-- =============================================================================

begin;

-- 1. Parents expose the composite keys the children reference.
alter table public.workspaces add constraint workspaces_org_id_id_key unique (org_id, id);
alter table public.projects add constraint projects_org_ws_id_key unique (org_id, workspace_id, id);

-- 2. Separate status, evidence and error.
alter table public.cli_runs
  add column execution_status text
    check (execution_status in ('queued', 'staging', 'running', 'succeeded', 'failed', 'rejected', 'cancelled', 'unknown')),
  add column error_code text check (error_code ~ '^[A-Z][A-Z0-9_]{1,63}$'),
  add column input_manifest_sha256 text check (input_manifest_sha256 ~ '^[0-9a-f]{64}$'),
  add column request_sha256 text check (request_sha256 ~ '^[0-9a-f]{64}$'),
  add column idempotency_key text check (char_length(idempotency_key) between 8 and 128);

alter table public.cli_runs drop constraint cli_runs_evidence_class_check;
alter table public.cli_runs add constraint cli_runs_evidence_class_check
  check (evidence_class in ('NONE', 'SIMULATED', 'HARDWARE_SUBMITTED', 'REFUSED'));
-- 'REFUSED' stays valid for legacy rows only; new rows say what they are.
alter table public.cli_runs add constraint cli_runs_new_rows_classified check (
  execution_status is null
  or (evidence_class <> 'REFUSED'
      and request_sha256 is not null
      and (evidence_class = 'NONE') = (execution_status <> 'succeeded'))
);  -- legacy rows have execution_status null, so this validates immediately

-- 3. Idempotency is scoped to the organization: another tenant can never collide with, or learn about, a key.
create unique index cli_runs_org_idempotency_key on public.cli_runs (org_id, idempotency_key) where idempotency_key is not null;
alter table public.cli_runs add constraint cli_runs_org_id_id_key unique (org_id, id);

-- 4. Tenant-consistent relationships (MATCH SIMPLE: a null project_id is not checked).
alter table public.cli_runs add constraint cli_runs_workspace_same_org
  foreign key (org_id, workspace_id) references public.workspaces (org_id, id) on delete cascade not valid;
alter table public.cli_runs add constraint cli_runs_project_same_org
  foreign key (org_id, workspace_id, project_id) references public.projects (org_id, workspace_id, id)
  on delete set null (project_id) not valid;

-- 5. Only the server records runs.
revoke insert on public.cli_runs from authenticated;
drop policy if exists cli_runs_insert on public.cli_runs;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- Atomically records one terminal run, or returns the run already recorded under the same key.
--   created=true                       new row
--   created=false, conflict=false      same org + key + request: the stored run (nothing new is written)
--   created=false, conflict=true       same org + key, different request: nothing is written
create or replace function private.record_cli_run(r jsonb)
returns table (run_id uuid, created boolean, conflict boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid := (r ->> 'org_id')::uuid;
  v_actor uuid := (r ->> 'actor_id')::uuid;
  v_key text := r ->> 'idempotency_key';
  v_req text := r ->> 'request_sha256';
  v_existing record;
begin
  if not exists (
    select 1 from public.organization_members m
    where m.org_id = v_org and m.user_id = v_actor and m.role in ('owner', 'admin', 'operator', 'member')
  ) then
    raise exception 'actor is not a member of this organization' using errcode = '42501';
  end if;
  if v_key is null or v_req is null then
    raise exception 'idempotency_key and request_sha256 are required' using errcode = '22023';
  end if;

  insert into public.cli_runs (
    org_id, workspace_id, project_id, task_id, actor_id, command, args, governance_tier, approved_by,
    exit_code, stdout_excerpt, stderr_excerpt, artifact_sha256, evidence_class, hardware, shots_used, duration_ms,
    execution_status, error_code, input_manifest_sha256, request_sha256, idempotency_key)
  values (
    v_org, (r ->> 'workspace_id')::uuid, (r ->> 'project_id')::uuid, (r ->> 'task_id')::uuid, v_actor,
    r ->> 'command', coalesce(r -> 'args', '[]'::jsonb), (r ->> 'governance_tier')::smallint, (r ->> 'approved_by')::uuid,
    (r ->> 'exit_code')::integer, coalesce(r ->> 'stdout_excerpt', ''), coalesce(r ->> 'stderr_excerpt', ''),
    r ->> 'artifact_sha256', r ->> 'evidence_class', coalesce((r ->> 'hardware')::boolean, false),
    coalesce((r ->> 'shots_used')::integer, 0), (r ->> 'duration_ms')::integer,
    r ->> 'execution_status', r ->> 'error_code', r ->> 'input_manifest_sha256', v_req, v_key)
  on conflict (org_id, idempotency_key) where idempotency_key is not null do nothing
  returning id into run_id;

  if run_id is not null then
    created := true; conflict := false; return next; return;
  end if;
  select c.id, c.request_sha256 into v_existing
    from public.cli_runs c where c.org_id = v_org and c.idempotency_key = v_key;
  run_id := v_existing.id; created := false; conflict := v_existing.request_sha256 is distinct from v_req;
  return next;
end
$$;

revoke all on function private.record_cli_run(jsonb) from public, anon, authenticated;
grant usage on schema private to service_role;
grant execute on function private.record_cli_run(jsonb) to service_role;

commit;

-- =============================================================================
-- PRE-CHECK before step 6 (read-only). Each query must return zero rows; any row needs a reviewed decision,
-- never an automatic rewrite.
--   select id from public.cli_runs c where not exists
--     (select 1 from public.workspaces w where w.id = c.workspace_id and w.org_id = c.org_id);
--   select id from public.cli_runs c where c.project_id is not null and not exists
--     (select 1 from public.projects p where p.id = c.project_id and p.org_id = c.org_id and p.workspace_id = c.workspace_id);
--
-- STEP 6, separately, after the pre-check is clean:
--   alter table public.cli_runs validate constraint cli_runs_workspace_same_org;
--   alter table public.cli_runs validate constraint cli_runs_project_same_org;
--
-- ROLLBACK (restores the current schema; rows written with the new columns lose those columns):
--   begin;
--   drop function if exists private.record_cli_run(jsonb);
--   grant insert on public.cli_runs to authenticated;
--   create policy cli_runs_insert on public.cli_runs for insert to authenticated with check (
--     (select public.has_org_role(org_id, array['owner', 'admin', 'operator', 'member'])) and (select auth.uid()) = actor_id);
--   alter table public.cli_runs drop constraint if exists cli_runs_project_same_org,
--     drop constraint if exists cli_runs_workspace_same_org, drop constraint if exists cli_runs_org_id_id_key,
--     drop constraint if exists cli_runs_new_rows_classified;
--   drop index if exists public.cli_runs_org_idempotency_key;
--   update public.cli_runs set evidence_class = 'REFUSED' where evidence_class = 'NONE';
--   alter table public.cli_runs drop constraint cli_runs_evidence_class_check;
--   alter table public.cli_runs add constraint cli_runs_evidence_class_check
--     check (evidence_class in ('SIMULATED', 'HARDWARE_SUBMITTED', 'REFUSED'));
--   alter table public.cli_runs drop column execution_status, drop column error_code,
--     drop column input_manifest_sha256, drop column request_sha256, drop column idempotency_key;
--   alter table public.projects drop constraint projects_org_ws_id_key;
--   alter table public.workspaces drop constraint workspaces_org_id_id_key;
--   commit;
-- =============================================================================
