-- =============================================================================
-- OSIRIS Security Remediation Migration (Iteration 2)
-- Revokes anonymous (anon) and PUBLIC execute privileges on SECURITY DEFINER
-- organization membership, role, and quota RPCs, and hardens default function
-- privileges in the public schema.
--
-- Verified prior to migration:
-- 1. Zero `to anon` RLS policies reference `is_org_member`, `has_org_role`, or
--    `consume_org_quota` (`marketplace_public_select` uses `visibility = 'public'`;
--    `public_proofs_read` uses `true`).
-- 2. All tenant RLS policies referencing `is_org_member` or `has_org_role` are
--    scoped strictly `to authenticated`.
-- 3. Each function already sets `security definer set search_path = ''` and
--    binds to `(select auth.uid())`.
-- =============================================================================

begin;

-- 1. Revoke anonymous & PUBLIC execution on the three confirmed SECURITY DEFINER functions
revoke all on function public.consume_org_quota(uuid, integer, integer, integer) from public, anon;
grant execute on function public.consume_org_quota(uuid, integer, integer, integer) to authenticated, service_role;

revoke all on function public.has_org_role(uuid, text[]) from public, anon;
grant execute on function public.has_org_role(uuid, text[]) to authenticated, service_role;

revoke all on function public.is_org_member(uuid) from public, anon;
grant execute on function public.is_org_member(uuid) to authenticated, service_role;

-- 2. Prevent future public functions from inheriting Supabase's default `anon` EXECUTE grant
alter default privileges
  revoke execute on functions from public, anon;

alter default privileges in schema public
  revoke execute on functions from public, anon;

commit;
