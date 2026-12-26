-- After 008. Its restrictive scope policy continues to enforce an eligible
-- Neon identity, current organization membership, matching role and no SSO.
begin;
set local lock_timeout = '5s';

grant insert (org_id, workspace_id, file_path, content_sha256, storage_object_path, git_branch, commit_sha, updated_by),
      update (content_sha256, storage_object_path, git_branch, commit_sha, updated_by, updated_at)
  on qal.workspace_sync_blobs to qal_app;

-- The writer must also belong to this exact workspace. Neither keys nor
-- creator IDs are writable through an update to another workspace.
create policy sync_insert on qal.workspace_sync_blobs for insert to qal_app with check (
  updated_by=qal.actor() and qal.allowed(org_id,true)
  and exists (
    select 1 from qal.horus_memberships m join qal.workspaces w on w.org_id=m.org_id and w.id=m.workspace_id
    where m.user_id=qal.actor() and m.role in ('owner','admin','operator','member')
      and (m.org_id,m.workspace_id)=(workspace_sync_blobs.org_id,workspace_sync_blobs.workspace_id)
  )
);
create policy sync_update on qal.workspace_sync_blobs for update to qal_app using (
  qal.allowed(org_id,true) and exists (
    select 1 from qal.horus_memberships m join qal.workspaces w on w.org_id=m.org_id and w.id=m.workspace_id
    where m.user_id=qal.actor() and m.role in ('owner','admin','operator','member')
      and (m.org_id,m.workspace_id)=(workspace_sync_blobs.org_id,workspace_sync_blobs.workspace_id)
  )
) with check (updated_by=qal.actor() and qal.allowed(org_id,true));
commit;
