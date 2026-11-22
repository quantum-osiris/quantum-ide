-- DRAFT, NOT APPLIED. Needs owner approval before going into supabase/migrations/ or near production.
-- Records the verified input hash and the execution status in their own columns instead of inside stdout_excerpt.
-- The inline check constraint is auto-named cli_runs_evidence_class_check (Postgres default); verify with
--   select conname from pg_constraint where conrelid = 'public.cli_runs'::regclass;
begin;
alter table public.cli_runs
  add column if not exists input_sha256 text check (input_sha256 is null or input_sha256 ~ '^[0-9a-f]{64}$'),
  add column if not exists execution_status text check (execution_status is null or execution_status in ('completed', 'not_delivered', 'unknown', 'refused'));
alter table public.cli_runs drop constraint if exists cli_runs_evidence_class_check;
alter table public.cli_runs add constraint cli_runs_evidence_class_check
  check (evidence_class in ('SIMULATED', 'HARDWARE_SUBMITTED', 'REFUSED', 'UNKNOWN'));
commit;
-- Rollback: drop both columns; restore the three-value check after updating any 'UNKNOWN' rows.
