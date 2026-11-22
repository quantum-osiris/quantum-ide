-- =============================================================================
-- OSIRIS Quantum IDE — Fix First-Login Organization Provisioning RLS (2026-11-21)
--
-- Problem:
--   `orgs_select` previously checked ONLY `(select public.is_org_member(id))`.
--   Because `is_org_member` is `LANGUAGE sql STABLE`, PostgreSQL evaluates it
--   against the pre-statement snapshot during `INSERT INTO public.organizations
--   ... RETURNING id`, BEFORE the row inserted by `AFTER INSERT` trigger
--   `trg_org_auto_owner` into `public.organization_members` is visible to that
--   snapshot. As a result, PostgREST rejected every new user's first-login
--   organization creation with HTTP 403 / SQLSTATE 42501.
--
-- Fix:
--   Allow `created_by = (select auth.uid())` in `orgs_select` alongside
--   `(select public.is_org_member(id))`. Tenant isolation remains strict:
--   only organization members or the authenticated creator (whom
--   `trg_org_auto_owner` enrolls as `owner` in the same transaction) can read
--   the row.
-- =============================================================================

drop policy if exists orgs_select on public.organizations;
create policy orgs_select on public.organizations
  for select to authenticated
  using (
    (select public.is_org_member(id))
    or created_by = (select auth.uid())
  );
