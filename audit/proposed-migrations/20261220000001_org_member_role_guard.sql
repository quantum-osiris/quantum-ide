-- PROPOSED, NOT APPLIED. Lives outside supabase/migrations on purpose so that no Supabase
-- integration applies it automatically. Review, test on a non-production branch, then move it.
--
-- Finding QAL-SEC-003 (audit/SECURITY_FINDINGS.md): the live policy `members_manage` on
-- public.organization_members lets any 'admin' insert, update or delete any member row in the
-- organization, including setting their own role to 'owner' or removing an owner.
--
-- After this change:
--   * owners manage every member row (unchanged for owners);
--   * admins manage only non-owner rows and cannot create or assign the 'owner' role.
-- Organization provisioning is unaffected: public.handle_new_organization() is SECURITY DEFINER
-- and inserts the creator's 'owner' row without passing through these policies.
-- Not handled here: preventing removal of the last owner by an owner (separate decision).

begin;

drop policy if exists members_manage on public.organization_members;

drop policy if exists members_owner_manage on public.organization_members;
create policy members_owner_manage on public.organization_members
  for all to authenticated
  using ((select public.has_org_role(org_id, array['owner'])))
  with check ((select public.has_org_role(org_id, array['owner'])));

drop policy if exists members_admin_manage_non_owner on public.organization_members;
create policy members_admin_manage_non_owner on public.organization_members
  for all to authenticated
  using ((select public.has_org_role(org_id, array['admin'])) and role <> 'owner')
  with check ((select public.has_org_role(org_id, array['admin'])) and role <> 'owner');

commit;
